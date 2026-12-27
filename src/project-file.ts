import { strFromU8, unzipSync } from "fflate";
import type { AmsTray, PrinterStatus } from "./types.js";

/** Facts about one sliced plate, read from a .gcode.3mf file. */
export interface PlateInfo {
  plate: number;
  filaments: Array<{ id: number; type: string; color: string }>;
  slotCount: number;
  printerModelId?: string;
  nozzleDiameter?: string;
  bedType?: string;
  minutes?: number;
  grams?: number;
}

export interface SlotChoice {
  filament: number;
  slot: number;
}

export interface LoadedTray {
  slot: number;
  type: string;
  color: string;
}

const MAX_METADATA_BYTES = 5 * 1024 * 1024;

// Bambu Studio's own model ids, from its machine profiles.
const MODEL_IDS: Record<string, string> = {
  "A1 MINI": "N1",
  A1: "N2S",
  P1P: "C11",
  P1S: "C12",
  X1C: "BL-P001",
  X1: "BL-P002",
  X1E: "C13",
};

function attributes(tag: string): Record<string, string> {
  return Object.fromEntries(
    Array.from(tag.matchAll(/([\w-]+)\s*=\s*"([^"]*)"/g), (m) => [m[1], m[2]]),
  );
}

function hexColor(color: string | undefined): string {
  return (color || "").replace("#", "").slice(0, 6).toUpperCase();
}

function parsePlate(section: string): Omit<PlateInfo, "bedType"> {
  const metadata: Record<string, string> = {};
  for (const [tag] of section.matchAll(/<metadata\b[^>]*>/g)) {
    const { key, value } = attributes(tag);
    if (key) metadata[key] = value ?? "";
  }
  const filaments = Array.from(section.matchAll(/<filament\b[^>]*>/g), ([tag]) => {
    const values = attributes(tag);
    return { id: Number(values.id), type: values.type || "", color: hexColor(values.color) };
  });
  const mapped = (metadata.filament_maps || "").split(/\s+/).filter(Boolean).length;
  const seconds = Number(metadata.prediction);
  const grams = Number(metadata.weight);
  return {
    plate: Number(metadata.index),
    filaments,
    slotCount: Math.max(mapped, ...filaments.map((f) => f.id), 0),
    printerModelId: metadata.printer_model_id || undefined,
    nozzleDiameter: metadata.nozzle_diameters?.split(/[,\s]+/)[0] || undefined,
    minutes: seconds > 0 ? Math.round(seconds / 60) : undefined,
    grams: grams > 0 ? grams : undefined,
  };
}

function openProject(data: Uint8Array): { plates: number[]; entries: Record<string, Uint8Array> } {
  const plates: number[] = [];
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(data, {
      filter: (file) => {
        const gcode = /^Metadata\/plate_(\d+)\.gcode$/.exec(file.name);
        if (gcode) plates.push(Number(gcode[1]));
        return (
          /^Metadata\/(slice_info\.config|plate_\d+\.json)$/.test(file.name) &&
          file.originalSize <= MAX_METADATA_BYTES
        );
      },
    });
  } catch {
    throw new Error("The file could not be opened as a 3MF. It may be damaged or only partly uploaded.");
  }
  if (plates.length === 0) {
    throw new Error("The file has not been sliced. Slice it in Bambu Studio and export the plate first.");
  }
  return { plates: plates.sort((a, b) => a - b), entries };
}

export function slicedPlates(data: Uint8Array): number[] {
  return openProject(data).plates;
}

/** Reads the plate to print. Throws instead of guessing when anything is unclear. */
export function readProjectFile(data: Uint8Array, wantedPlate?: number): PlateInfo {
  const { plates, entries } = openProject(data);
  if (wantedPlate === undefined && plates.length > 1) {
    throw new Error(`The file has several sliced plates (${plates.join(", ")}). Say which one to print.`);
  }
  const plate = wantedPlate ?? plates[0];
  if (!plates.includes(plate)) {
    throw new Error(`Plate ${plate} is not sliced in this file. Sliced plates: ${plates.join(", ")}.`);
  }

  const sliceInfo = entries["Metadata/slice_info.config"];
  const sections = sliceInfo
    ? Array.from(strFromU8(sliceInfo).matchAll(/<plate>([\s\S]*?)<\/plate>/g), (m) => parsePlate(m[1]))
    : [];
  const info = sections.find((section) => section.plate === plate);
  if (!info || info.filaments.length === 0) {
    throw new Error("The file does not say which filament it needs, so it can't be checked against the printer.");
  }
  if (info.filaments.some((f) => !Number.isInteger(f.id) || f.id < 1 || f.id > 64 || !f.type)) {
    throw new Error("The filament list in the file is not readable, so it can't be checked against the printer.");
  }

  let bedType: string | undefined;
  const plateJson = entries[`Metadata/plate_${plate}.json`];
  if (plateJson) {
    try {
      const parsed = JSON.parse(strFromU8(plateJson)) as { bed_type?: unknown };
      if (typeof parsed.bed_type === "string") bedType = parsed.bed_type;
    } catch {
      // The build plate is shown to the user as unknown when this is unreadable.
    }
  }
  return { ...info, bedType };
}

export function loadedTrays(status: PrinterStatus): LoadedTray[] {
  const trays: LoadedTray[] = [];
  for (const unit of status.ams?.ams ?? []) {
    const unitNumber = Number(unit.id);
    // Units numbered from 128 hold one spool each and use another numbering.
    if (!(unitNumber >= 0 && unitNumber < 4)) continue;
    for (const tray of (unit.tray ?? []) as AmsTray[]) {
      if (!tray.tray_type) continue;
      trays.push({
        slot: unitNumber * 4 + Number(tray.id) + 1,
        type: tray.tray_type,
        color: hexColor(tray.tray_color),
      });
    }
  }
  return trays;
}

export function describeTrays(trays: LoadedTray[]): string {
  if (trays.length === 0) return "none";
  return trays.map((t) => `slot ${t.slot}: ${t.type} #${t.color}`).join("; ");
}

/**
 * Chooses an AMS slot for every filament. Without explicit choices, both the
 * material and the colour must match exactly one loaded slot.
 */
export function chooseSlots(info: PlateInfo, trays: LoadedTray[], choices: SlotChoice[] = []): SlotChoice[] {
  for (const choice of choices) {
    if (!info.filaments.some((f) => f.id === choice.filament)) {
      throw new Error(`This plate does not use filament ${choice.filament}.`);
    }
  }
  return info.filaments.map((filament) => {
    const needed = `filament ${filament.id} (${filament.type} #${filament.color})`;
    const chosen = choices.filter((c) => c.filament === filament.id);
    if (chosen.length > 1) throw new Error(`More than one slot was given for ${needed}.`);
    if (chosen.length === 1) {
      const tray = trays.find((t) => t.slot === chosen[0].slot);
      if (!tray) throw new Error(`Slot ${chosen[0].slot} is empty. Loaded: ${describeTrays(trays)}.`);
      if (tray.type.toUpperCase() !== filament.type.toUpperCase()) {
        throw new Error(`Slot ${tray.slot} holds ${tray.type}, but the file needs ${needed}.`);
      }
      return { filament: filament.id, slot: tray.slot };
    }
    const matches = trays.filter(
      (t) => t.type.toUpperCase() === filament.type.toUpperCase() && t.color === filament.color,
    );
    if (matches.length !== 1) {
      throw new Error(
        `${matches.length === 0 ? "No loaded slot matches" : "Several loaded slots match"} ${needed}. ` +
          `Loaded: ${describeTrays(trays)}. Ask which slot to use, then pass it in filament_slots.`,
      );
    }
    return { filament: filament.id, slot: matches[0].slot };
  });
}

/** The printer's format: one entry per project filament, -1 for those not used. */
export function toAmsMapping(info: PlateInfo, slots: SlotChoice[]): number[] {
  const mapping = Array<number>(info.slotCount).fill(-1);
  for (const { filament, slot } of slots) mapping[filament - 1] = slot - 1;
  return mapping;
}

/** Throws on a definite mismatch; returns warnings for what could not be checked. */
export function checkPrinterFit(info: PlateInfo, model: string | undefined, status: PrinterStatus): string[] {
  const warnings: string[] = [];
  const expected = MODEL_IDS[(model || "").trim().toUpperCase()];
  if (expected && info.printerModelId) {
    if (expected !== info.printerModelId) {
      throw new Error(`The file was sliced for a different printer model, not the ${model}. Slice it again for the ${model}.`);
    }
  } else {
    warnings.push("I could not confirm the file was sliced for this printer model.");
  }
  const loadedNozzle = Number(status.nozzle_diameter);
  const slicedNozzle = Number(info.nozzleDiameter);
  if (loadedNozzle > 0 && slicedNozzle > 0) {
    if (loadedNozzle !== slicedNozzle) {
      throw new Error(`The file was sliced for a ${slicedNozzle} mm nozzle, but the printer has a ${loadedNozzle} mm nozzle.`);
    }
  } else {
    warnings.push("I could not confirm the nozzle size.");
  }
  return warnings;
}
