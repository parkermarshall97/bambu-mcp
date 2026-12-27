import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPrinterFit, chooseSlots, loadedTrays, readProjectFile, toAmsMapping } from "../dist/project-file.js";
import { idleStatus, project } from "./helpers.mjs";

const trays = loadedTrays(idleStatus());
const pla = (color, id = 1) => ({ id, type: "PLA", color });

test("empty slots are not offered", () => {
  assert.deepEqual(trays.map((t) => t.slot), [1, 2, 4]);
});

test("several plates need a choice instead of printing the first", () => {
  const data = project({ plates: [{ index: 1 }, { index: 2 }] });
  assert.throws(() => readProjectFile(data), /several sliced plates/);
  assert.equal(readProjectFile(data, 2).plate, 2);
  assert.throws(() => readProjectFile(data, 3), /not sliced/);
});

test("damaged and unreadable files are refused", () => {
  assert.throws(() => readProjectFile(new Uint8Array([1, 2, 3])), /could not be opened/);
  assert.throws(() => readProjectFile(project({ plates: [{ filaments: [] }] })), /which filament/);
});

test("an unmatched colour is refused instead of falling back to a slot", () => {
  const info = readProjectFile(project({ plates: [{ filaments: [pla("#00FF00")] }] }));
  assert.throws(() => chooseSlots(info, trays), /No loaded slot matches/);
  assert.deepEqual(chooseSlots(info, trays, [{ filament: 1, slot: 2 }]), [{ filament: 1, slot: 2 }]);
});

test("the same colour in another material is refused", () => {
  const info = readProjectFile(project({ plates: [{ filaments: [pla("#000000")] }] }));
  assert.throws(() => chooseSlots(info, trays), /No loaded slot matches/);
  assert.throws(() => chooseSlots(info, trays, [{ filament: 1, slot: 4 }]), /holds PETG/);
  assert.throws(() => chooseSlots(info, trays, [{ filament: 1, slot: 3 }]), /empty/);
});

test("two slots with the same filament need a choice", () => {
  const info = readProjectFile(project());
  assert.throws(() => chooseSlots(info, [...trays, { slot: 5, type: "PLA", color: "FFFFFF" }]), /Several/);
});

test("unused filaments are sent as -1", () => {
  const filaments = [pla("#FF6A13", 2), pla("#FFFFFF", 4)];
  const info = readProjectFile(project({ plates: [{ maps: "1 1 1 1 1", filaments }] }));
  assert.deepEqual(toAmsMapping(info, chooseSlots(info, trays)), [-1, 1, -1, 0, -1]);
});

test("a file for another printer or nozzle is refused", () => {
  const status = idleStatus();
  assert.deepEqual(checkPrinterFit(readProjectFile(project()), "A1", status), []);
  assert.throws(() => checkPrinterFit(readProjectFile(project({ plates: [{ model: "N1" }] })), "A1", status), /different printer/);
  assert.throws(() => checkPrinterFit(readProjectFile(project({ plates: [{ nozzle: "0.6" }] })), "A1", status), /nozzle/);
  assert.equal(checkPrinterFit(readProjectFile(project({ plates: [{ model: "" }] })), "A1", {}).length, 2);
});
