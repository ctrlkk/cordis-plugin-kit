export const logLevels = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof logLevels)[number];

export interface LogEntry {
  sequence: number;
  time: string;
  source: string;
  level: LogLevel;
  message: string;
  fields: Record<string, string | number>;
}

export interface LogPage {
  entries: LogEntry[];
  sources: string[];
  cursor: string;
  reset: boolean;
  more: boolean;
}
