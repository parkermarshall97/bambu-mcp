import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Confirmations } from "../confirmations.js";
import type { FleetManager, PrinterConnection } from "../fleet-manager.js";
import {
  checkPrinterFit,
  chooseSlots,
  describeTrays,
  loadedTrays,
  readProjectFile,
  toAmsMapping,
} from "../project-file.js";
import type { PlateInfo, SlotChoice } from "../project-file.js";
import { errorText, textResult } from "../types.js";
import type { PrinterStatus } from "../types.js";
import { confirmationParameter, needsApproval, waitForState } from "./approval.js";
import { checkFileName } from "./files.js";

const READY_STATES = ["IDLE", "FINISH", "FAILED"];
const MAX_FILE_BYTES = 500 * 1024 * 1024;

interface StartPlan {
  printer: string;
  file: string;
  size: number;
  date: string;
  info: PlateInfo;
  slots: SlotChoice[];
  loaded: string;
  timelapse: boolean;
}

function assertReady(status: PrinterStatus): void {
  const state = status.gcode_state ?? "UNKNOWN";
  if (!READY_STATES.includes(state)) {
    throw new Error(`Nothing was started. The printer's state is ${state}, so it is not ready for a new print.`);
  }
}

async function findRemote(connection: PrinterConnection, file: string) {
  const found = (await connection.files.list()).find((f) => !f.isDirectory && f.name === file);
  if (!found) throw new Error(`${file} is not on the printer. Upload it first.`);
  if (found.size > MAX_FILE_BYTES) throw new Error(`${file} is too large to check.`);
  return found;
}

export function describePlan(plan: StartPlan, printerName: string, warnings: string[]): string {
  const { info } = plan;
  const filaments = plan.slots.map(({ filament, slot }) => {
    const needed = info.filaments.find((f) => f.id === filament);
    return `- Filament ${filament} (${needed?.type} #${needed?.color}) from AMS slot ${slot}`;
  });
  const estimate = [
    info.minutes ? `about ${Math.floor(info.minutes / 60)} h ${info.minutes % 60} min` : "",
    info.grams ? `${info.grams} g` : "",
  ].filter(Boolean);
  return [
    `Start "${plan.file}", plate ${info.plate}, on ${printerName}.`,
    ...filaments,
    `- Loaded now: ${plan.loaded}`,
    `- Build plate it was sliced for: ${info.bedType?.replace(/_/g, " ") ?? "unknown"}. Check that this one is on the printer.`,
    `- Estimate: ${estimate.join(", ") || "not in the file"}`,
    ...warnings.map((w) => `- Warning: ${w}`),
    "- The printer must be clear of any earlier print.",
  ].join("\n");
}

export function registerStartTool(server: McpServer, fleet: FleetManager, confirmations: Confirmations): void {
  server.registerTool(
    "start_print",
    {
      description:
        "Start a sliced .3mf that is already on the printer. Needs the user's yes: the first call checks the file, plate and filament, then only describes the print and returns a confirmation code.",
      inputSchema: {
        printer: z.string().optional().describe("Printer ID. Omit when there is only one."),
        file: z.string().optional().describe("File name from list_files. Needed on the first call."),
        plate: z.number().int().positive().optional().describe("Needed only when the file has several sliced plates."),
        filament_slots: z
          .array(z.object({ filament: z.number().int().positive(), slot: z.number().int().positive() }))
          .optional()
          .describe("AMS slot for each filament, both counted from 1. Needed only when colours don't match exactly; ask the user."),
        timelapse: z.boolean().optional().describe("Default: false"),
        confirmation_code: confirmationParameter,
      },
      annotations: { destructiveHint: true },
    },
    async ({ printer, file, plate, filament_slots, timelapse, confirmation_code }) => {
      try {
        if (confirmation_code) {
          return await startApproved(fleet, confirmations.redeem<StartPlan>("start_print", confirmation_code));
        }
        if (!file) return textResult("Say which file to print.", true);
        const name = checkFileName(file);
        const connection = fleet.resolvePrinter(printer);
        const status = await connection.mqtt.requestStatus();
        assertReady(status);
        const remote = await findRemote(connection, name);
        const { id, name: printerName, model } = connection.config;
        const info = readProjectFile(await connection.files.read(name), plate);
        const warnings = checkPrinterFit(info, model, status);
        const trays = loadedTrays(status);
        const plan: StartPlan = {
          printer: id,
          file: name,
          size: remote.size,
          date: remote.date,
          info,
          slots: chooseSlots(info, trays, filament_slots),
          loaded: describeTrays(trays),
          timelapse: timelapse ?? false,
        };
        return needsApproval(describePlan(plan, printerName, warnings), confirmations.request("start_print", plan));
      } catch (error) {
        return textResult(errorText(error), true);
      }
    },
  );
}

async function startApproved(fleet: FleetManager, plan: StartPlan) {
  const connection = fleet.resolvePrinter(plan.printer);
  const status = await connection.mqtt.requestStatus();
  assertReady(status);
  const remote = await findRemote(connection, plan.file);
  if (remote.size !== plan.size || remote.date !== plan.date) {
    return textResult("Nothing was started. The file on the printer changed after it was approved, so ask again.", true);
  }
  if (describeTrays(loadedTrays(status)) !== plan.loaded) {
    return textResult("Nothing was started. The loaded filament changed after it was approved, so ask again.", true);
  }
  await connection.mqtt.printFile({
    file: plan.file,
    plate: plan.info.plate,
    amsMapping: toAmsMapping(plan.info, plan.slots),
    timelapse: plan.timelapse,
  });
  const reached = await waitForState(connection.mqtt, ["PREPARE", "RUNNING", "SLICING"], 30_000);
  return reached.matched
    ? textResult(`The printer reports that it has started (${reached.state}).`)
    : textResult(`The command was accepted, but the printer still reports ${reached.state}. Don't say it has started; check get_status first.`, true);
}
