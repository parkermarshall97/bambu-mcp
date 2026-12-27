#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { FleetManager } from "./fleet-manager.js";
import { loadConfig } from "./config.js";
import { Confirmations } from "./confirmations.js";
import { runSetup } from "./setup.js";
import { registerFileTools } from "./tools/files.js";
import { registerJobTools } from "./tools/jobs.js";
import { registerManagementTools } from "./tools/management.js";
import { registerStartTool } from "./tools/start.js";
import { registerStatusTools } from "./tools/status.js";

const fleet = new FleetManager();

function createServer(): McpServer {
  const server = new McpServer({ name: "bambu-mcp", version: "2.0.0" });
  const confirmations = new Confirmations();
  registerManagementTools(server, fleet);
  registerStatusTools(server, fleet);
  registerFileTools(server, fleet);
  registerStartTool(server, fleet, confirmations);
  registerJobTools(server, fleet, confirmations);
  return server;
}

// Connect to all configured printers on startup
async function connectConfiguredPrinters(): Promise<void> {
  const config = loadConfig();
  if (config.printers.length === 0) {
    console.error(
      "No printers configured. Run the setup command to add one.",
    );
    return;
  }

  console.error(`Found ${config.printers.length} configured printer(s).`);

  const results = await Promise.allSettled(
    config.printers.map(async (printer) => {
      try {
        await fleet.connectPrinter(printer);
        console.error(`Connected to ${printer.name} (${printer.id}).`);
      } catch (err: any) {
        console.error(
          `Failed to connect to ${printer.name} (${printer.id}): ${err.message}`,
        );
        throw err;
      }
    }),
  );

  const connected = results.filter((r) => r.status === "fulfilled").length;
  console.error(
    `${connected}/${config.printers.length} printer(s) connected.`,
  );
}

async function main(): Promise<void> {
  if (process.argv[2] === "setup") {
    await runSetup(process.argv.slice(3));
    return;
  }
  // Start MCP server first so it's available immediately
  const transport = new StdioServerTransport();
  await createServer().connect(transport);
  console.error("Bambu MCP server running on stdio.");

  // Connect to printers in the background — don't block startup
  connectConfiguredPrinters().catch((err) => {
    console.error("Printer connection error:", err.message);
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
