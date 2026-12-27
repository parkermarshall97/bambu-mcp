import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as fs from "fs";
import * as path from "path";
import { z } from "zod";
import type { FleetManager } from "../fleet-manager.js";
import { readProjectFile, slicedPlates } from "../project-file.js";
import { errorText, textResult } from "../types.js";

const BUSY_STATES = ["RUNNING", "PAUSE", "PREPARE", "SLICING"];

/** Only plain names are accepted: no folders, control characters or quotes. */
export function checkFileName(name: string): string {
  if (!/^[^\\/:*?"<>|\x00-\x1f\x7f]+\.3mf$/i.test(name) || name.startsWith(".")) {
    throw new Error("Give the plain name of a sliced .3mf file, without a folder.");
  }
  return name;
}

export function registerFileTools(server: McpServer, fleet: FleetManager): void {
  server.registerTool(
    "list_files",
    {
      description: "List the .3mf files in the printer's top folder. Changes nothing.",
      inputSchema: {
        printer: z.string().optional().describe("Printer ID. Omit when there is only one."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ printer }) => {
      try {
        const connection = fleet.resolvePrinter(printer);
        const files = (await connection.files.list()).filter(
          (f) => !f.isDirectory && f.name.toLowerCase().endsWith(".3mf"),
        );
        if (files.length === 0) return textResult("No .3mf files are on the printer.");
        return textResult(files.map((f) => `${f.name} (${Math.ceil(f.size / 1024)} KB, ${f.date})`).join("\n"));
      } catch (error) {
        return textResult(errorText(error), true);
      }
    },
  );

  server.registerTool(
    "upload_file",
    {
      description:
        "Copy a sliced .3mf from this computer to the printer. Does not start a print. Refuses unsliced files, and refuses while the printer is busy.",
      inputSchema: {
        printer: z.string().optional().describe("Printer ID. Omit when there is only one."),
        local_path: z.string().describe("Full path of the sliced .3mf file"),
        replace: z.boolean().optional().describe("Replace a file of the same name on the printer. Default: false"),
      },
      annotations: { destructiveHint: true },
    },
    async ({ printer, local_path, replace }) => {
      try {
        const name = checkFileName(path.basename(local_path));
        const { config, mqtt, files } = fleet.resolvePrinter(printer);
        // Fails early on a file that start_print would refuse anyway.
        const data = await fs.promises.readFile(local_path);
        for (const plate of slicedPlates(data)) readProjectFile(data, plate);
        const status = await mqtt.requestStatus();
        if (BUSY_STATES.includes(status.gcode_state ?? "")) {
          return textResult("The printer is busy, so nothing was uploaded. Try again when it is idle.", true);
        }
        if (!replace) {
          const existing = await files.list();
          if (existing.some((f) => f.name.toLowerCase() === name.toLowerCase())) {
            return textResult(`${name} is already on the printer. Pass replace: true to replace it.`, true);
          }
        }
        await files.upload(local_path, name);
        return textResult(`Uploaded ${name} to ${config.name}. Nothing is printing yet.`);
      } catch (error) {
        return textResult(errorText(error), true);
      }
    },
  );
}
