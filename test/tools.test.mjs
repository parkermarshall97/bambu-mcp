import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { harness, idleStatus, project } from "./helpers.mjs";

const running = () => idleStatus({ gcode_state: "RUNNING", mc_percent: 42, subtask_name: "cat" });

test("a print is described first and only starts with the code", async () => {
  const { call, sent } = await harness();
  const preview = await call("start_print", { file: "part.3mf" });
  assert.match(preview.text, /NOTHING HAS BEEN SENT/);
  assert.match(preview.text, /AMS slot 1/);
  assert.match(preview.text, /textured plate/);
  assert.match(preview.text, /1 h 12 min, 23.4 g/);
  assert.equal(sent.length, 0);
  const started = await call("start_print", { confirmation_code: preview.code });
  assert.equal(started.isError, false, started.text);
  assert.deepEqual(sent, [{ name: "start", file: "part.3mf", plate: 1, amsMapping: [0], timelapse: false }]);
});

test("a code works once and only for its own action", async () => {
  const { call, sent, printer } = await harness();
  const { code } = await call("start_print", { file: "part.3mf" });
  assert.equal((await call("cancel_print", { confirmation_code: code })).isError, true);
  assert.equal((await call("start_print", { confirmation_code: code })).isError, true);
  assert.equal((await call("start_print", { confirmation_code: "deadbeef" })).isError, true);
  const second = await call("start_print", { file: "part.3mf" });
  await call("start_print", { confirmation_code: second.code });
  printer.status = idleStatus();
  assert.equal((await call("start_print", { confirmation_code: second.code })).isError, true);
  assert.equal(sent.length, 1);
});

test("a file, filament or printer state that changes after approval blocks the start", async () => {
  for (const change of [
    (p) => (p.date = "2026-12-28"),
    (p) => (p.status = idleStatus({ ams: { ams: [] } })),
    (p) => (p.status = running()),
  ]) {
    const { call, sent, printer } = await harness();
    const { code } = await call("start_print", { file: "part.3mf" });
    change(printer);
    assert.equal((await call("start_print", { confirmation_code: code })).isError, true);
    assert.equal(sent.length, 0);
  }
});

test("pause, resume and cancel each need their own code", async () => {
  const { call, sent, printer } = await harness({ status: running() });
  for (const [tool, name] of [["pause_print", "pause"], ["resume_print", "resume"], ["cancel_print", "stop"]]) {
    const before = sent.length;
    const preview = await call(tool);
    assert.match(preview.text, /cat/);
    assert.equal(sent.length, before);
    const done = await call(tool, { confirmation_code: preview.code });
    assert.equal(done.isError, false, done.text);
    assert.equal(sent.at(-1).name, name);
  }
  assert.equal(printer.status.gcode_state, "FAILED");
});

test("cancel does not hit a different print than the one approved", async () => {
  const { call, sent, printer } = await harness({ status: running() });
  const { code } = await call("cancel_print");
  printer.status = { ...running(), subtask_name: "other" };
  assert.equal((await call("cancel_print", { confirmation_code: code })).isError, true);
  assert.equal(sent.length, 0);
});

test("nothing to pause when idle", async () => {
  const { call } = await harness();
  const result = await call("pause_print");
  assert.equal(result.isError, true);
  assert.equal(result.code, undefined);
});

test("upload refuses unsliced files, busy printers and silent overwrites", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "bambu-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const good = path.join(folder, "part.3mf");
  const raw = path.join(folder, "raw.3mf");
  fs.writeFileSync(good, project());
  fs.writeFileSync(raw, project({ sliced: [] }));
  const { call, sent, printer } = await harness();
  assert.match((await call("upload_file", { local_path: raw })).text, /not been sliced/);
  assert.match((await call("upload_file", { local_path: good })).text, /already on the printer/);
  printer.status = running();
  assert.match((await call("upload_file", { local_path: good, replace: true })).text, /busy/);
  assert.equal(sent.length, 0);
  printer.status = idleStatus();
  assert.equal((await call("upload_file", { local_path: good, replace: true })).isError, false);
  assert.equal(sent.length, 1);
});

test("file names cannot carry folders or extra commands", async () => {
  const { call } = await harness();
  for (const file of ["../x.3mf", "a/b.3mf", "x.3mf\r\nDELE y.3mf", "x.gcode"]) {
    assert.match((await call("start_print", { file })).text, /plain name/);
  }
});
