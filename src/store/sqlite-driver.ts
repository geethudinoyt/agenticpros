import { DatabaseSync } from "node:sqlite";
import type { SqlDriver } from "./driver.ts";

/** Local driver for dev + tests, backed by Node's built-in SQLite. */
export class SqliteDriver implements SqlDriver {
  private db: DatabaseSync;

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = OFF;");
  }

  async all<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    return stmt.all(...(params as (string | number | null)[])) as T[];
  }

  async get<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T | null> {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...(params as (string | number | null)[]));
    return (row as T | undefined) ?? null;
  }

  async run(
    sql: string,
    params: unknown[] = [],
  ): Promise<{ changes: number; lastRowId: number | null }> {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...(params as (string | number | null)[]));
    return {
      changes: Number(res.changes ?? 0),
      lastRowId: res.lastInsertRowid != null ? Number(res.lastInsertRowid) : null,
    };
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = await fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* ignore rollback errors */
      }
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}
