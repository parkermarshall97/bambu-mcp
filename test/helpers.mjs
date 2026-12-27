import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { strToU8, zipSync } from "fflate";
import { Confirmations } from "../dist/confirmations.js";
import { FleetManager } from "../dist/fleet-manager.js";
import { registerFileTools } from "../dist/tools/files.js";
import { registerJobTools } from "../dist/tools/jobs.js";
import { registerStartTool } from "../dist/tools/start.js";

export function plateXml({ index = 1, model = "N2S", nozzle = "0.4", maps = "1", filaments } = {}) {
  const list = filaments ?? [{ id: 1, type: "PLA", color: "#FFFFFF" }];
  return `<plate>
    <metadata key="index" value="${index}"/>
    <metadata key="printer_model_id" value="${model}"/>
    <metadata key="nozzle_diameters" value="${nozzle}"/>
    <metadata key="prediction" value="4320"/>
    <metadata key="weight" value="23.4"/>
    <metadata key="filament_maps" value="${maps}"/>
    ${list.map((f) => `<filament id="${f.id}" type="${f.type}" color="${f.color}" used_g="1"/>`).join("\n")}
  </plate>`;
}

export function project({ plates = [{}], sliced } = {}) {
  const files = {
    "Metadata/slice_info.config": strToU8(`<?xml version="1.0"?><config>${plates.map(plateXml).join("")}</config>`),
  };
  for (const n of sliced ?? plates.map((p) => p.index ?? 1)) {
    files[`Metadata/plate_${n}.gcode`] = strToU8("G28");
    files[`Metadata/plate_${n}.json`] = strToU8('{"bed_type":"textured_plate"}');
  }
  return zipSync(files);
}

export function idleStatus(extra = {}) {
  return {
    gcode_state: "IDLE",
    mc_percent: 0,
    nozzle_diameter: "0.4",
    ams: {
      ams: [
        {
          id: "0",
          tray: [
            { id: "0", tray_type: "PLA", tray_color: "FFFFFFFF" },
            { id: "1", tray_type: "PLA", tray_color: "FF6A13FF" },
            { id: "2" },
            { id: "3", tray_type: "PETG", tray_color: "000000FF" },
          ],
        },
      ],
    },
    ...extra,
  };
}

/** A printer that records every command, wired to the real tools over MCP. */
export async function harness({ status = idleStatus(), remote = { "part.3mf": project() } } = {}) {
  const sent = [];
  const printer = { status, remote, sent, date: "2026-12-27", obey: true };
  const move = (name, state) => async (options) => {
    sent.push(options ? { name, ...options } : { name });
    if (printer.obey) printer.status = { ...printer.status, gcode_state: state };
  };
  const fleet = new FleetManager();
  fleet.printers.set("a1", {
    config: { id: "a1", name: "A1", host: "x", accessCode: "SECRET12", serialNumber: "S", model: "A1" },
    mqtt: {
      requestStatus: async () => printer.status,
      getCachedStatus: () => printer.status,
      printFile: move("start", "PREPARE"),
      pausePrint: move("pause", "PAUSE"),
      resumePrint: move("resume", "RUNNING"),
      stopPrint: move("stop", "FAILED"),
    },
    files: {
      list: async () =>
        Object.entries(printer.remote).map(([name, data]) => ({
          name,
          size: data.length,
          date: printer.date,
          isDirectory: false,
        })),
      read: async (name) => Buffer.from(printer.remote[name]),
      upload: async (path, name) => void sent.push({ name: "upload", path, file: name }),
    },
  });
  const server = new McpServer({ name: "test", version: "0" });
  const confirmations = new Confirmations();
  registerFileTools(server, fleet);
  registerStartTool(server, fleet, confirmations);
  registerJobTools(server, fleet, confirmations);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content[0].text;
    return { text, isError: Boolean(result.isError), code: /confirmation_code "(\w+)"/.exec(text)?.[1] };
  };
  return { printer, sent, call };
}
