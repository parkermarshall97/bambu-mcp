import { BambuMQTTClient } from "./mqtt-client.js";
import { printerFiles } from "./ftp-client.js";
import type { PrinterFiles } from "./ftp-client.js";
import type { PrinterConfig } from "./types.js";

export interface PrinterConnection {
  config: PrinterConfig;
  mqtt: BambuMQTTClient;
  files: PrinterFiles;
}

export class FleetManager {
  private printers: Map<string, PrinterConnection> = new Map();

  async connectPrinter(config: PrinterConfig): Promise<void> {
    // Disconnect existing connection if re-adding
    const existing = this.printers.get(config.id);
    if (existing) {
      existing.mqtt.disconnect();
    }

    const mqttClient = new BambuMQTTClient({
      host: config.host,
      port: 8883,
      username: "bblp",
      password: config.accessCode,
      deviceId: config.serialNumber,
      model: config.model,
    });

    await mqttClient.connect();
    this.printers.set(config.id, {
      config,
      mqtt: mqttClient,
      files: printerFiles(config.host, config.accessCode),
    });
  }

  disconnectPrinter(id: string): void {
    const conn = this.printers.get(id);
    if (conn) {
      conn.mqtt.disconnect();
      this.printers.delete(id);
    }
  }

  disconnectAll(): void {
    for (const conn of this.printers.values()) {
      conn.mqtt.disconnect();
    }
    this.printers.clear();
  }

  getPrinter(id: string): PrinterConnection | undefined {
    return this.printers.get(id);
  }

  getAllPrinters(): PrinterConnection[] {
    return Array.from(this.printers.values());
  }

  listIds(): string[] {
    return Array.from(this.printers.keys());
  }

  hasPrinter(id: string): boolean {
    return this.printers.has(id);
  }

  get size(): number {
    return this.printers.size;
  }

  /** The named printer, or the only one. Actions never run on several at once. */
  resolvePrinter(id?: string): PrinterConnection {
    const available = this.listIds().join(", ") || "none";
    const printer = id
      ? this.getPrinter(id)
      : this.size === 1
        ? this.getAllPrinters()[0]
        : undefined;
    if (printer) return printer;
    if (id) throw new Error(`Printer '${id}' is not connected. Connected: ${available}.`);
    if (this.size === 0) throw new Error("No printer is connected. Try reconnect_printer.");
    throw new Error(`Several printers are connected. Say which one: ${available}.`);
  }
}
