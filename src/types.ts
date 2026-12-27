export interface PrinterConfig {
  id: string;
  name: string;
  host: string;
  accessCode: string;
  serialNumber: string;
  model?: string;
}

export interface AppConfig {
  printers: PrinterConfig[];
}

export interface AmsTray {
  id: string;
  tray_color?: string;
  tray_type?: string;
  remain?: number;
}

export interface PrinterStatus {
  gcode_state?: string;
  mc_percent?: number;
  mc_remaining_time?: number;
  layer_num?: number;
  total_layer_num?: number;
  subtask_name?: string;
  nozzle_diameter?: string;
  print_error?: number;
  ams?: {
    ams?: Array<{ id: string; tray?: AmsTray[] }>;
    tray_now?: string;
  };
  lights_report?: Array<{ node: string; mode: string }>;
  // Printers send many more fields than the ones named here.
  [key: string]: any;
}

export interface TextResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export function textResult(text: string, isError = false): TextResult {
  return { content: [{ type: "text", text }], ...(isError ? { isError } : {}) };
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
