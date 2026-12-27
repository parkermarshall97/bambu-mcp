import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Confirmations } from "../dist/confirmations.js";
import { assertAccepted, BambuMQTTClient } from "../dist/mqtt-client.js";

test("the server offers only the agreed tools", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "bambu-server-"));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["dist/index.js"],
      env: { ...process.env, BAMBU_MCP_CONFIG_DIR: folder },
      stderr: "ignore",
    }),
  );
  const { tools } = await client.listTools();
  await client.close();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "cancel_print",
    "get_status",
    "list_files",
    "list_printers",
    "pause_print",
    "reconnect_printer",
    "resume_print",
    "start_print",
    "upload_file",
  ]);
});

test("no private key is shipped", () => {
  for (const file of fs.readdirSync("src", { recursive: true })) {
    const full = path.join("src", file);
    if (fs.statSync(full).isFile()) assert.ok(!fs.readFileSync(full, "utf-8").includes("PRIVATE KEY"));
  }
});

test("confirmation codes expire", () => {
  let now = 0;
  const confirmations = new Confirmations(() => now);
  const code = confirmations.request("start_print", {});
  now = 11 * 60 * 1000;
  assert.throws(() => confirmations.redeem("start_print", code), /expired/);
});

function connectedClient(reply) {
  const mqtt = new BambuMQTTClient({ host: "x", port: 1, username: "u", password: "p", deviceId: "S", model: "A1" });
  const published = [];
  const wire = new EventEmitter();
  wire.publish = (_topic, text, done) => {
    const message = JSON.parse(text);
    published.push(message);
    done();
    for (const answer of reply(message)) setImmediate(() => wire.emit("message", "t", Buffer.from(JSON.stringify(answer))));
  };
  mqtt.client = wire;
  mqtt.connected = true;
  return { mqtt, published };
}

test("status waits for a full report, not a partial one", async () => {
  const { mqtt } = connectedClient(() => [
    { print: { mc_percent: 1 } },
    { print: { gcode_state: "IDLE", mc_percent: 0, ams: {} } },
  ]);
  mqtt.client.on("message", (_topic, payload) => {
    mqtt.lastStatus = { ...mqtt.lastStatus, ...JSON.parse(payload).print };
  });
  assert.equal((await mqtt.requestStatus(1000)).gcode_state, "IDLE");
});

test("status fails instead of returning old data", async () => {
  const { mqtt } = connectedClient(() => []);
  await assert.rejects(mqtt.requestStatus(20), /full status report/);
});

test("the start command points at the uploaded file", async () => {
  const { mqtt, published } = connectedClient(({ print }) => [
    { print: { sequence_id: print.sequence_id, result: "success" } },
  ]);
  await mqtt.printFile({ file: "part.3mf", plate: 2, amsMapping: [-1, 0], timelapse: false });
  assert.equal(published[0].print.url, "file:///sdcard/part.3mf");
  assert.equal(published[0].print.param, "Metadata/plate_2.gcode");
  assert.deepEqual(published[0].print.ams_mapping, [-1, 0]);
});

test("a refused command is reported as refused", () => {
  assert.throws(() => assertAccepted({ result: "failed", reason: "mqtt message verify failed" }), /verify failed/);
  assert.doesNotThrow(() => assertAccepted({ result: "success" }));
});
