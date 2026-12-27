import * as readline from "readline";
import { getConfigPath, savePrinter } from "./config.js";

const OPTIONS = ["id", "name", "host", "serial", "model"] as const;
type Option = (typeof OPTIONS)[number];

const USAGE = `Save a printer, so its access code never has to be typed into a chat.

  node dist/index.js setup --id a1 --name "My A1" --host 192.168.1.50 --serial SERIAL --model A1

The access code is asked for separately and is not shown as you type.`;

export function parseSetupArgs(args: string[]): Partial<Record<Option, string>> {
  const values: Partial<Record<Option, string>> = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i].replace(/^--/, "") as Option;
    const value = args[i + 1];
    if (!args[i].startsWith("--") || !OPTIONS.includes(name) || !value) {
      throw new Error(`Unexpected option: ${args[i]}\n\n${USAGE}`);
    }
    values[name] = value;
  }
  return values;
}

function readAccessCode(): Promise<string> {
  const isTerminal = Boolean(process.stdin.isTTY);
  if (isTerminal) process.stderr.write("Access code (hidden): ");
  const reader = readline.createInterface({
    input: process.stdin,
    // No output stream: the typed code is never echoed.
    terminal: isTerminal,
  });
  return new Promise((resolve) => {
    let answered = false;
    reader.once("line", (line) => {
      answered = true;
      reader.close();
      if (isTerminal) process.stderr.write("\n");
      resolve(line.trim());
    });
    reader.once("close", () => {
      if (!answered) resolve("");
    });
  });
}

export async function runSetup(args: string[]): Promise<void> {
  if (args.includes("--help")) {
    console.error(USAGE);
    return;
  }
  const { id, name, host, serial, model } = parseSetupArgs(args);
  if (!id || !host || !serial || !model) {
    throw new Error(`--id, --host, --serial and --model are required.\n\n${USAGE}`);
  }
  const accessCode = await readAccessCode();
  if (!accessCode) throw new Error("No access code was given. Nothing was saved.");
  savePrinter({ id, name: name || id, host, serialNumber: serial, model, accessCode });
  console.error(`Saved '${name || id}' to ${getConfigPath()}. Restart Claude to connect.`);
}
