import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getConfigPath, listStoredPrinters, loadConfig } from "../config.js";
import type { FleetManager } from "../fleet-manager.js";
import { errorText, textResult } from "../types.js";

export function registerManagementTools(server: McpServer, fleet: FleetManager): void {
  server.registerTool(
    "list_printers",
    {
      description: "List saved printers and whether each is connected. Changes nothing.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const printers = listStoredPrinters();
        if (printers.length === 0) {
          return textResult(
            `No printers are saved in ${getConfigPath()}. Add one with the setup command in the README. Never ask for the access code in chat.`,
          );
        }
        return textResult(
          printers
            .map((p) => {
              const connected = fleet.getPrinter(p.id)?.mqtt.isConnected();
              return `${p.name} (${p.id}), ${p.model || "model unknown"}: ${connected ? "connected" : "not connected"}`;
            })
            .join("\n"),
        );
      } catch (error) {
        return textResult(errorText(error), true);
      }
    },
  );

  server.registerTool(
    "reconnect_printer",
    {
      description: "Reconnect to a saved printer, for example after it was switched off. Does not affect a print.",
      inputSchema: {
        printer: z.string().optional().describe("Printer ID. Omit when only one is saved."),
      },
      annotations: { destructiveHint: false },
    },
    async ({ printer }) => {
      try {
        const saved = loadConfig().printers;
        const target = printer ? saved.find((p) => p.id === printer) : saved.length === 1 ? saved[0] : undefined;
        if (!target) {
          return textResult(`Say which printer: ${saved.map((p) => p.id).join(", ") || "none saved"}.`, true);
        }
        await fleet.connectPrinter(target);
        return textResult(`${target.name} is connected.`);
      } catch (error) {
        return textResult(errorText(error), true);
      }
    },
  );
}
