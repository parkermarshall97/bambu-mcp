import { spawnSync } from "child_process";
import * as path from "path";

/**
 * Protects the access code at rest. Windows ignores file permission bits, so
 * there the code is encrypted with DPAPI, which only the same Windows user on
 * the same PC can undo. Elsewhere the config file is readable by its owner only.
 */
const DPAPI_PREFIX = "dpapi:";

function runDpapi(method: "Protect" | "Unprotect", inputBase64: string): string {
  const powershell = path.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Security",
    "$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())",
    `$out = [Security.Cryptography.ProtectedData]::${method}($bytes, $null, 'CurrentUser')`,
    "[Console]::Out.Write([Convert]::ToBase64String($out))",
  ].join("; ");
  // The value goes through stdin so it never appears in the process list.
  const result = spawnSync(
    powershell,
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { input: inputBase64, encoding: "utf-8", timeout: 30_000, windowsHide: true },
  );
  if (result.error || result.status !== 0 || !result.stdout) {
    throw new Error(
      `Windows could not ${method === "Protect" ? "encrypt" : "decrypt"} the saved access code. Run the setup command again.`,
    );
  }
  return result.stdout.trim();
}

export function isProtected(stored: string): boolean {
  return stored.startsWith(DPAPI_PREFIX);
}

export function protectSecret(plain: string, platform = process.platform): string {
  if (platform !== "win32") return plain;
  const encrypted = runDpapi("Protect", Buffer.from(plain, "utf-8").toString("base64"));
  return DPAPI_PREFIX + encrypted;
}

export function revealSecret(stored: string): string {
  if (!isProtected(stored)) return stored;
  const decrypted = runDpapi("Unprotect", stored.slice(DPAPI_PREFIX.length));
  return Buffer.from(decrypted, "base64").toString("utf-8");
}
