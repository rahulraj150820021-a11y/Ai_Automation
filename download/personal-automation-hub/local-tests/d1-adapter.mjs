import { DatabaseSync } from "node:sqlite";

/**
 * Minimal D1-compatible adapter backed by node:sqlite (real SQLite).
 * Implements exactly the subset of the D1 API the worker uses:
 *
 *   db.prepare(sql).bind(...args).first([field])
 *   db.prepare(sql).bind(...args).all()
 *   db.prepare(sql).bind(...args).run()
 *   db.batch([statement, ...])
 *
 * Result shapes mirror D1:
 *   all()  -> { results: [...], success: true, meta: {} }
 *   run()  -> { success: true, meta: { changes, last_row_id } }
 *   batch() -> runs inside a transaction, like D1.
 */
class D1Statement {
  constructor(database, sql, params = []) {
    this.database = database;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new D1Statement(this.database, this.sql, params);
  }

  async all() {
    const rows = this.database.prepare(this.sql).all(...this.params);
    return { results: rows, success: true, meta: {} };
  }

  async first(field) {
    const rows = this.database.prepare(this.sql).all(...this.params);
    const row = rows.length ? rows[0] : null;
    if (field != null) return row ? row[field] : null;
    return row;
  }

  async run() {
    const info = this.database.prepare(this.sql).run(...this.params);
    return {
      success: true,
      meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) }
    };
  }
}

export class D1Database {
  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
  }

  exec(sql) {
    this.db.exec(sql);
  }

  prepare(sql) {
    return new D1Statement(this.db, sql);
  }

  async batch(statements) {
    this.db.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) {
        const info = this.db
          .prepare(statement.sql)
          .run(...statement.params);
        results.push({
          success: true,
          meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) }
        });
      }
      this.db.exec("COMMIT");
      return results;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Transaction already rolled back.
      }
      throw error;
    }
  }
}
