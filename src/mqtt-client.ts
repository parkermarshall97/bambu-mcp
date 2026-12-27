import * as mqtt from "mqtt";
import type { PrinterStatus } from "./types.js";

export interface MQTTConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  deviceId: string;
  model?: string;
}

/** Incremental reports carry only what changed; a full one always has these. */
export function isFullReport(payload: Buffer): boolean {
  try {
    const print = JSON.parse(payload.toString())?.print;
    return print?.gcode_state !== undefined && print?.mc_percent !== undefined && print?.ams !== undefined;
  } catch {
    return false;
  }
}

export function assertAccepted(response: any): void {
  const result = String(response?.result ?? "").toLowerCase();
  if ((result && result !== "success") || response?.err_code) {
    const reason = response?.reason || response?.err_code || "no reason given";
    throw new Error(
      `The printer refused the command (${reason}). LAN Only Mode and Developer Mode must both be on for this.`,
    );
  }
}

export class BambuMQTTClient {
  private client: mqtt.MqttClient | null = null;
  private config: MQTTConfig;
  private sequenceId: number = 0;
  private connected: boolean = false;
  private lastStatus: PrinterStatus = {};
  private lastStatusTime: number = 0;

  constructor(config: MQTTConfig) {
    this.config = config;
  }

  async connect(): Promise<void> {
    if (this.client) {
      try {
        this.client.end(true);
      } catch {}
      this.client = null;
      this.connected = false;
    }

    return new Promise((resolve, reject) => {
      let settled = false;

      // Overall timeout — if nothing happens in 15s, give up
      const overallTimeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            this.client?.end(true);
          } catch {}
          this.client = null;
          reject(new Error(`Connection to ${this.config.host} timed out after 15s`));
        }
      }, 15000);

      const options: mqtt.IClientOptions = {
        host: this.config.host,
        port: this.config.port,
        protocol: "mqtts",
        username: this.config.username,
        password: this.config.password,
        // Printers present a certificate for their serial number, signed by
        // Bambu's own CA, so normal checks can't pass on a local address.
        rejectUnauthorized: false,
        reconnectPeriod: 0,
        connectTimeout: 10000,
      };

      this.client = mqtt.connect(options);

      this.client.on("connect", () => {
        if (settled) return;
        settled = true;
        clearTimeout(overallTimeout);
        this.connected = true;
        this.client!.options.reconnectPeriod = 5000;

        const reportTopic = `device/${this.config.deviceId}/report`;
        this.client!.subscribe(reportTopic, (err) => {
          if (err) {
            console.error(`Failed to subscribe to ${reportTopic}:`, err);
            reject(err);
          } else {
            console.error(
              `Connected to printer ${this.config.deviceId} at ${this.config.host}`,
            );
            resolve();
          }
        });
      });

      this.client.on("message", (_topic, payload) => {
        try {
          const data = JSON.parse(payload.toString());
          const status = data.print || data.mc_print;
          if (status) {
            this.lastStatus = { ...this.lastStatus, ...status };
            this.lastStatusTime = Date.now();
          }
        } catch {}
      });

      this.client.on("error", (err) => {
        console.error("MQTT error:", err.message);
        if (!settled) {
          settled = true;
          clearTimeout(overallTimeout);
          try {
            this.client?.end(true);
          } catch {}
          this.client = null;
          reject(this.enhanceError(err));
        }
      });

      this.client.on("close", () => {
        this.connected = false;
        if (!settled) {
          settled = true;
          clearTimeout(overallTimeout);
          try {
            this.client?.end(true);
          } catch {}
          this.client = null;
          reject(
            this.enhanceError(
              new Error("Connection closed before MQTT handshake completed"),
            ),
          );
        }
      });

      this.client.on("reconnect", () => {
        console.error(`MQTT reconnecting to ${this.config.host}...`);
      });
    });
  }

  private enhanceError(err: Error): Error {
    const msg = err.message || "";
    if (msg.includes("ECONNRESET") || msg.includes("connack timeout")) {
      return new Error(
        `${msg}. Bambu printers allow only one MQTT client — close BambuStudio, OrcaSlicer, or Home Assistant and retry.`,
      );
    }
    return err;
  }

  disconnect(): void {
    if (this.client) {
      this.client.end();
      this.connected = false;
      this.lastStatus = {};
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  private nextSeqId(): string {
    return (this.sequenceId++).toString();
  }

  private isH2D(): boolean {
    const model = (this.config.model || "").toUpperCase().trim();
    return ["H2D", "H2D PRO", "H2DPRO", "H2C", "H2S"].includes(model);
  }

  private async sendCommand(
    command: string,
    params: Record<string, any> = {},
    waitForResponse = true,
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.client || !this.connected) {
        reject(new Error("MQTT client not connected"));
        return;
      }

      const sequenceId = this.nextSeqId();
      const topic = `device/${this.config.deviceId}/request`;
      const [type, cmd] = command.split(".");

      const message = {
        [type]: {
          sequence_id: sequenceId,
          command: cmd,
          ...params,
        },
      };

      if (!waitForResponse) {
        this.client.publish(topic, JSON.stringify(message), (err) => {
          if (err) reject(err);
          else resolve({ sent: true, command });
        });
        return;
      }

      const responseHandler = (_receivedTopic: string, payload: Buffer) => {
        try {
          const response = JSON.parse(payload.toString());
          const responseData = response[type];
          if (responseData && responseData.sequence_id === sequenceId) {
            this.client?.removeListener("message", responseHandler);
            clearTimeout(timer);
            resolve(responseData);
          }
        } catch {}
      };

      this.client.on("message", responseHandler);

      this.client.publish(topic, JSON.stringify(message), (err) => {
        if (err) {
          clearTimeout(timer);
          this.client?.removeListener("message", responseHandler);
          reject(err);
        }
      });

      const timer = setTimeout(() => {
        this.client?.removeListener("message", responseHandler);
        reject(new Error(`The printer did not answer the '${cmd}' command. It may still have received it, so check the status before trying again.`));
      }, 10000);
    });
  }

  // === Status ===

  /** Asks for a full report and waits for it, so decisions never use old data. */
  async requestStatus(timeoutMs = 20000): Promise<PrinterStatus> {
    const client = this.client;
    if (!client || !this.connected) throw new Error("The printer is not connected.");
    return new Promise((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        client.removeListener("message", onMessage);
        if (error) reject(error);
        else resolve(this.getCachedStatus());
      };
      // Registered after the connect-time listener, so the cache is already updated.
      const onMessage = (_topic: string, payload: Buffer) => {
        if (isFullReport(payload)) finish();
      };
      const timer = setTimeout(
        () => finish(new Error("The printer did not send a full status report in time.")),
        timeoutMs,
      );
      client.on("message", onMessage);
      this.sendCommand("pushing.pushall", {}, false).catch(finish);
    });
  }

  getCachedStatus(): PrinterStatus {
    return {
      ...this.lastStatus,
      _cached_at: this.lastStatusTime
        ? new Date(this.lastStatusTime).toISOString()
        : null,
      _age_seconds: this.lastStatusTime
        ? Math.round((Date.now() - this.lastStatusTime) / 1000)
        : null,
    };
  }

  // === Print Control ===

  async stopPrint(): Promise<void> {
    assertAccepted(await this.sendCommand("print.stop"));
  }

  async pausePrint(): Promise<void> {
    assertAccepted(await this.sendCommand("print.pause"));
  }

  async resumePrint(): Promise<void> {
    assertAccepted(await this.sendCommand("print.resume"));
  }

  /** Starts a sliced 3MF that is in the printer's top folder. */
  async printFile(options: {
    file: string;
    plate: number;
    amsMapping: number[];
    timelapse: boolean;
  }): Promise<void> {
    const h2 = this.isH2D();
    assertAccepted(
      await this.sendCommand("print.project_file", {
        param: `Metadata/plate_${options.plate}.gcode`,
        url: h2 ? `ftp:///${options.file}` : `file:///sdcard/${options.file}`,
        subtask_name: options.file,
        project_id: "0",
        profile_id: "0",
        task_id: "0",
        subtask_id: "0",
        bed_type: "auto",
        bed_leveling: true,
        flow_cali: false,
        vibration_cali: false,
        layer_inspect: false,
        timelapse: options.timelapse,
        use_ams: true,
        ams_mapping: options.amsMapping,
        // H2 printers reject the "file" field and expect this one instead.
        ...(h2 ? { nozzle_offset_cali: 0 } : { file: options.file }),
      }),
    );
  }
}
