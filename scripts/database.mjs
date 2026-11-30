import initSqlJs from "sql.js";
import fs from "node:fs/promises";
export async function database(filename) {
  const SQL = await initSqlJs();
  let bytes;
  try {
    if (filename) bytes = await fs.readFile(filename);
  } catch {}
  const sqlite = new SQL.Database(bytes);
  sqlite.run("PRAGMA foreign_keys=ON");
  if (!bytes) {
    for (const file of (await fs.readdir("drizzle"))
      .filter((f) => f.endsWith(".sql"))
      .sort())
      sqlite.run(await fs.readFile("drizzle/" + file, "utf8"));
  } else {
    const alters = [
      "ALTER TABLE content ADD COLUMN preview_file_id text",
      "ALTER TABLE attempts ADD COLUMN exam_session text",
      "ALTER TABLE attempts ADD COLUMN exam_seen text",
      "ALTER TABLE attempts ADD COLUMN interruption text",
      "ALTER TABLE attempts ADD COLUMN retry_explanation text",
      "ALTER TABLE attempts ADD COLUMN retry_status text",
      "CREATE UNIQUE INDEX IF NOT EXISTS attempts_exam_session ON attempts(user_id, test_id, batch_id) WHERE exam_session IS NOT NULL",
      "CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, subscription text NOT NULL)",
      "CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions(user_id)",
      "CREATE TABLE IF NOT EXISTS campus_notifications (id text PRIMARY KEY NOT NULL, audience text NOT NULL, user_id text, batch_id text, course_id text, kind text NOT NULL, title text NOT NULL, body text DEFAULT '' NOT NULL, link_tab text DEFAULT '' NOT NULL, entity_id text DEFAULT '' NOT NULL, created text NOT NULL)",
      "CREATE INDEX IF NOT EXISTS campus_notifications_lookup ON campus_notifications (audience, batch_id, user_id, created)",
      "ALTER TABLE attempts ADD summary text DEFAULT '{}' NOT NULL",
      "ALTER TABLE tickets ADD category text DEFAULT 'academic' NOT NULL",
      "ALTER TABLE tickets ADD messages text DEFAULT '[]' NOT NULL",
      "ALTER TABLE automation_sources ADD config text DEFAULT '{}' NOT NULL",
      "ALTER TABLE import_items ADD class_date text DEFAULT '' NOT NULL",
    ];
    for (const sql of alters) {
      try {
        sqlite.run(sql);
      } catch {}
    }
  }
  let pending = Promise.resolve();
  async function persist() {
    if (filename) {
      const data = sqlite.export();
      pending = pending.then(async () => {
        await fs.mkdir(".local", { recursive: true });
        await fs.writeFile(filename, data);
      });
      await pending;
    }
  }
  class Statement {
    constructor(sql, args = []) {
      this.sql = sql;
      this.args = args;
    }
    bind(...args) {
      return new Statement(this.sql, args);
    }
    async all() {
      const s = sqlite.prepare(this.sql);
      try {
        s.bind(this.args);
        const results = [];
        while (s.step()) results.push(s.getAsObject());
        return { results };
      } finally {
        s.free();
      }
    }
    async first() {
      return (await this.all()).results[0] || null;
    }
    async run() {
      sqlite.run(this.sql, this.args);
      const changes = sqlite.getRowsModified();
      await persist();
      return { success: true, meta: { changes } };
    }
  }
  return {
    prepare: (sql) => new Statement(sql),
    async batch(statements) {
      sqlite.run("BEGIN");
      try {
        const result = [];
        for (const s of statements) {
          sqlite.run(s.sql, s.args);
          result.push({ success: true });
        }
        sqlite.run("COMMIT");
        await persist();
        return result;
      } catch (e) {
        sqlite.run("ROLLBACK");
        throw e;
      }
    },
    close: () => sqlite.close(),
  };
}
export function memoryBucket() {
  const files = new Map();
  return {
    async put(k, v) {
      files.set(k, v);
    },
    async get(k) {
      const b = files.get(k);
      return b ? { body: b } : null;
    },
    async delete(k) {
      files.delete(k);
    },
  };
}
