export interface DispatchSettings {
  debounceMs: number;
  maxQueue: number;
}

export interface DispatchStatus {
  settings: DispatchSettings;
  runnerName: string | null;
  testRunnerEnabled: boolean;
  pendingMessages: number;
  activeTurns: number;
  completedTurns: number;
  failedTurns: number;
  overflowMessages: number;
}
