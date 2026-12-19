// Types for app.mjs, so the TypeScript browser tests can import it.

export interface Running {
  /** For example http://127.0.0.1:41234. */
  origin: string;
  close(): Promise<void>;
}

export const FRONTEND: string;
export function startApi(): Promise<Running>;
export function buildApp(options: { outDir: string; apiOrigin: string }): Promise<void>;
export function serveApp(dir: string): Promise<Running>;
