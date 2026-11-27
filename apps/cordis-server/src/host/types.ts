import type { BackendPlugin } from "cordis-plugin-sdk/host";

interface CommonHostOptions {
  pluginsDir: string;
  dataDir: string;
  publicOrigin?: string;
}

export interface ArtifactHostOptions extends CommonHostOptions {
  webDir?: string;
  watchArtifacts?: boolean;
  source?: never;
}

interface SourceHostOptions extends CommonHostOptions {
  source: {
    loadBackend(file: string): Promise<BackendPlugin>;
    frontendUrl(id: string): string;
  };
}

export type HostOptions = ArtifactHostOptions | SourceHostOptions;
