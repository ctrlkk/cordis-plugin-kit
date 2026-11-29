export interface DispatchSettings {
  debounce_ms: number;
  max_queue: number;
  preprocess_group_media: boolean;
}

export interface DispatchStatus {
  settings: DispatchSettings;
  /** 当前接入的 Agent 名称；未接入时为 null。 */
  agent: string | null;
  testAgentEnabled: boolean;
  sessions: number;
  pendingMessages: number;
  activeTurns: number;
  completedTurns: number;
  failedTurns: number;
  droppedMessages: number;
}
