import { z } from "zod";
import type { BambuMQTTClient } from "../mqtt-client.js";
import { textResult } from "../types.js";
import type { TextResult } from "../types.js";

export const confirmationParameter = z
  .string()
  .optional()
  .describe(
    "Leave out at first. Pass the code from the first call only after the user has seen that description and said yes to it.",
  );

export function needsApproval(description: string, code: string): TextResult {
  return textResult(
    `NOTHING HAS BEEN SENT TO THE PRINTER.\n\n${description}\n\n` +
      "Show this to the user and wait for their yes. An earlier or general approval does not count. " +
      `After their yes, call this tool again with confirmation_code "${code}" (works once, for 10 minutes).`,
  );
}

/** Watches the printer's own reports, because an accepted command is not proof. */
export async function waitForState(
  mqtt: Pick<BambuMQTTClient, "getCachedStatus">,
  expected: string[],
  timeoutMs = 20_000,
  pollMs = 500,
): Promise<{ matched: boolean; state: string }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = mqtt.getCachedStatus().gcode_state ?? "UNKNOWN";
    if (expected.includes(state)) return { matched: true, state };
    if (Date.now() >= deadline) return { matched: false, state };
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
