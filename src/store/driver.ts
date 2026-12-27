/** Minimal SQL surface implemented by the node:sqlite driver (local engine + tests). */
export interface SqlDriver {
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  run(
    sql: string,
    params?: unknown[],
  ): Promise<{ changes: number; lastRowId: number | null }>;
  exec(sql: string): Promise<void>;
  /** Run `fn` atomically (BEGIN / COMMIT / ROLLBACK). */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}
