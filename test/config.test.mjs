import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, test } from "node:test";
import { getConfigPath, listStoredPrinters, loadConfig, savePrinter } from "../dist/config.js";
import { parseSetupArgs } from "../dist/setup.js";

const printer = { id: "a1", name: "A1", host: "192.0.2.1", accessCode: "12345678", serialNumber: "S", model: "A1" };

beforeEach(() => {
  process.env.BAMBU_MCP_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "bambu-config-"));
});

function assertProtected() {
  if (process.platform === "win32") {
    assert.ok(!fs.readFileSync(getConfigPath(), "utf-8").includes(printer.accessCode));
  } else {
    assert.equal(fs.statSync(getConfigPath()).mode & 0o777, 0o600);
  }
}

test("a saved access code is protected and can be read back", () => {
  savePrinter(printer);
  assertProtected();
  assert.deepEqual(loadConfig().printers, [printer]);
  assert.ok(!JSON.stringify(listStoredPrinters()).includes(printer.accessCode));
});

test("a plain-text config from an older version keeps working and becomes protected", () => {
  fs.writeFileSync(getConfigPath(), JSON.stringify({ printers: [printer] }), { mode: 0o644 });
  assert.deepEqual(loadConfig().printers, [printer]);
  assertProtected();
  assert.deepEqual(loadConfig().printers, [printer]);
});

test("a damaged config is reported and never overwritten", () => {
  fs.writeFileSync(getConfigPath(), "{oops");
  assert.throws(() => savePrinter(printer), /not valid JSON/);
  assert.equal(fs.readFileSync(getConfigPath(), "utf-8"), "{oops");
});

test("setup takes the access code from stdin and never prints it", () => {
  const args = ["dist/index.js", "setup", "--id", "a1", "--host", "192.0.2.1", "--serial", "S", "--model", "A1"];
  const result = spawnSync(process.execPath, args, { input: "12345678\n", encoding: "utf-8", env: process.env });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!(result.stdout + result.stderr).includes("12345678"));
  assert.equal(loadConfig().printers[0].accessCode, "12345678");
  assert.throws(() => parseSetupArgs(["--access-code", "1"]), /Unexpected option/);
});
