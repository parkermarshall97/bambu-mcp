import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { isProtected, protectSecret, revealSecret } from "./secrets.js";
import type { AppConfig, PrinterConfig } from "./types.js";

function configDir(): string {
  return process.env.BAMBU_MCP_CONFIG_DIR || path.join(os.homedir(), ".bambu-mcp");
}

export function getConfigPath(): string {
  return path.join(configDir(), "printers.json");
}

/** Reads the file as stored: access codes may still be encrypted. */
function readStored(): AppConfig {
  let text: string;
  try {
    text = fs.readFileSync(getConfigPath(), "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { printers: [] };
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    // Never treat a damaged file as empty: the next save would erase it.
    throw new Error(`${getConfigPath()} is not valid JSON. Fix or remove it, then try again.`);
  }
  const printers = (parsed as Partial<AppConfig> | null)?.printers;
  if (!Array.isArray(printers)) {
    throw new Error(`${getConfigPath()} has no printer list. Fix or remove it, then try again.`);
  }
  return { printers };
}

function writeStored(config: AppConfig): void {
  fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const target = getConfigPath();
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, target);
}

/** Printers without their access codes decrypted. Safe for listing. */
export function listStoredPrinters(): Array<Omit<PrinterConfig, "accessCode">> {
  return readStored().printers.map(({ accessCode: _hidden, ...rest }) => rest);
}

/**
 * Loads printers ready to connect. Access codes saved in plain text by older
 * versions are protected the first time they are read.
 */
export function loadConfig(): AppConfig {
  const stored = readStored();
  if (process.platform === "win32") {
    if (stored.printers.some((p) => !isProtected(p.accessCode))) {
      for (const printer of stored.printers) {
        if (isProtected(printer.accessCode)) continue;
        const encrypted = protectSecret(printer.accessCode);
        if (revealSecret(encrypted) !== printer.accessCode) {
          throw new Error("Could not verify the encrypted access code; the config was not changed.");
        }
        printer.accessCode = encrypted;
      }
      writeStored(stored);
    }
  } else if (stored.printers.length > 0) {
    fs.chmodSync(getConfigPath(), 0o600);
  }
  return {
    printers: stored.printers.map((p) => ({ ...p, accessCode: revealSecret(p.accessCode) })),
  };
}

export function savePrinter(printer: PrinterConfig): void {
  const stored = readStored();
  const entry = { ...printer, accessCode: protectSecret(printer.accessCode) };
  const index = stored.printers.findIndex((p) => p.id === printer.id);
  if (index >= 0) stored.printers[index] = entry;
  else stored.printers.push(entry);
  writeStored(stored);
}
