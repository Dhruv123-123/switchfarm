import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS project_memory_notes (
      project_id TEXT NOT NULL,
      note_key TEXT NOT NULL,
      title TEXT NOT NULL,
      text TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT NOT NULL,
      updated_by_thread_id TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, note_key)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_context_sharing (
      thread_id TEXT PRIMARY KEY,
      project_memory INTEGER NOT NULL DEFAULT 1,
      follow_thread_ids_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    )
  `;
});
