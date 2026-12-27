import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Confirmations } from "../confirmations.js";
import type { FleetManager } from "../fleet-manager.js";
import type { BambuMQTTClient } from "../mqtt-client.js";
import { errorText, textResult } from "../types.js";
import type { PrinterStatus } from "../types.js";
import { confirmationParameter, needsApproval, waitForState } from "./approval.js";

interface JobPlan {
  printer: string;
  job: string;
}

interface JobAction {
  tool: string;
  verb: string;
  description: string;
  allowedFrom: string[];
  expected: string[];
  send: (mqtt: BambuMQTTClient) => Promise<void>;
}

const ACTIONS: JobAction[] = [
  {
    tool: "pause_print",
    verb: "Pause",
    description: "Pause the current print.",
    allowedFrom: ["RUNNING", "PREPARE"],
    expected: ["PAUSE"],
    send: (mqtt) => mqtt.pausePrint(),
  },
  {
    tool: "resume_print",
    verb: "Resume",
    description: "Resume a paused print.",
    allowedFrom: ["PAUSE"],
    expected: ["RUNNING", "PREPARE"],
    send: (mqtt) => mqtt.resumePrint(),
  },
  {
    tool: "cancel_print",
    verb: "Cancel",
    description: "Cancel the current print. It cannot be continued afterwards.",
    allowedFrom: ["RUNNING", "PAUSE", "PREPARE", "SLICING"],
    expected: ["FAILED", "IDLE", "FINISH"],
    send: (mqtt) => mqtt.stopPrint(),
  },
];

function jobName(status: PrinterStatus): string {
  return status.subtask_name || "the current print";
}

export function registerJobTools(server: McpServer, fleet: FleetManager, confirmations: Confirmations): void {
  for (const action of ACTIONS) {
    server.registerTool(
      action.tool,
      {
        description: `${action.description} Needs the user's yes: the first call only describes the action and returns a confirmation code.`,
        inputSchema: {
          printer: z.string().optional().describe("Printer ID. Omit when there is only one."),
          confirmation_code: confirmationParameter,
        },
        annotations: { destructiveHint: true },
      },
      async ({ printer, confirmation_code }) => {
        try {
          const approved = confirmation_code
            ? confirmations.redeem<JobPlan>(action.tool, confirmation_code)
            : undefined;
          const { config, mqtt } = fleet.resolvePrinter(approved?.printer ?? printer);
          const status = await mqtt.requestStatus();
          const state = status.gcode_state ?? "UNKNOWN";
          if (!action.allowedFrom.includes(state)) {
            return textResult(`Nothing was sent. The printer's state is ${state}, so there is nothing to ${action.verb.toLowerCase()}.`, true);
          }
          const job = jobName(status);
          if (!approved) {
            const code = confirmations.request<JobPlan>(action.tool, { printer: config.id, job });
            const progress = status.mc_percent === undefined ? "" : ` at ${status.mc_percent}%`;
            return needsApproval(`${action.verb} "${job}" on ${config.name}${progress}.`, code);
          }
          if (approved.job !== job) {
            return textResult("Nothing was sent. A different print is running now, so ask again.", true);
          }
          await action.send(mqtt);
          const reached = await waitForState(mqtt, action.expected);
          return reached.matched
            ? textResult(`${action.verb} confirmed by the printer. Its state is now ${reached.state}.`)
            : textResult(`The command was sent, but the printer still reports ${reached.state}. Check it before saying this worked.`, true);
        } catch (error) {
          return textResult(errorText(error), true);
        }
      },
    );
  }
}
