import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "./persistence/Sqlite.ts";
import * as ProjectContext from "./projectContext.ts";

const layer = ProjectContext.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));

const projectId = ProjectId.make("project-1");
const claudeThread = ThreadId.make("thread-claude");
const codexThread = ThreadId.make("thread-codex");

const seedThread = Effect.fn("seedThread")(function* (threadId: ThreadId, provider: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
       created_at, updated_at, payload_json)
    VALUES (${threadId}, ${projectId}, ${`${provider} thread`}, ${provider}, 'full-access',
      'default', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '{}')
  `;
});

const seedMessage = Effect.fn("seedMessage")(function* (
  threadId: ThreadId,
  id: string,
  role: string,
  text: string,
  at: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages
      (message_id, thread_id, role, streaming, created_at, updated_at, payload_json, search_text)
    VALUES (${id}, ${threadId}, ${role}, 0, ${at}, ${at}, ${JSON.stringify({ text })}, ${text})
  `;
});

it.layer(layer)("ProjectContextService", (it) => {
  it.effect("shares project memory and followed threads with a thread's agent", () =>
    Effect.gen(function* () {
      const context = yield* ProjectContext.ProjectContextService;
      const sql = yield* SqlClient.SqlClient;
      const missing = yield* context
        .setNote({ projectId, key: "decisions", text: "x", updatedBy: "client" })
        .pipe(Effect.flip);
      assert.include(missing.message, "t3_project_list");
      yield* sql`
        INSERT INTO projection_projects
          (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${projectId}, 'Project', '/tmp/project', '[]', '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z')
      `;
      yield* seedThread(claudeThread, "claudeAgent");
      yield* seedThread(codexThread, "codex");
      yield* seedMessage(claudeThread, "m1", "user", "Which database?", "2026-01-01T00:00:01.000Z");
      yield* seedMessage(
        claudeThread,
        "m2",
        "assistant",
        "Use SQLite.",
        "2026-01-01T00:00:02.000Z",
      );

      // A thread's own conversation stays private until it follows another thread.
      assert.deepStrictEqual(yield* context.forThread(codexThread), []);

      yield* context.setNote({
        projectId,
        key: "decisions",
        title: "Decisions",
        text: "Ship on Friday.",
        updatedBy: "agent",
        threadId: claudeThread,
      });
      yield* context.setNote({
        projectId,
        key: "reference",
        text: "Long reference.",
        pinned: false,
        updatedBy: "user",
      });
      const memory = yield* context.forThread(codexThread);
      assert.deepStrictEqual(
        memory.map((note) => note.key),
        ["project_memory_decisions", "project_memory_index"],
      );
      assert.include(memory[0]?.text, "Ship on Friday.");
      assert.include(memory[1]?.text, "reference");
      assert.notInclude(memory[1]?.text, "Long reference.");

      yield* context.setSharing({ threadId: codexThread, followThreadIds: [claudeThread] });
      const followed = (yield* context.forThread(codexThread)).at(-1);
      assert.strictEqual(followed?.key, "followed_thread_thread-claude");
      assert.include(followed?.text, "Which database?");
      assert.include(followed?.text, "Use SQLite.");

      // Turning project memory off keeps the followed thread.
      yield* context.setSharing({ threadId: codexThread, projectMemory: false });
      assert.deepStrictEqual(
        (yield* context.forThread(codexThread)).map((note) => note.key),
        ["followed_thread_thread-claude"],
      );

      // A driver that ignores appContext gets the notes inline, once per change.
      assert.strictEqual(yield* context.inlineForThread(codexThread, "codex"), "");
      assert.include(yield* context.inlineForThread(codexThread, "opencode"), "Use SQLite.");
      assert.strictEqual(yield* context.inlineForThread(codexThread, "opencode"), "");

      // Codex drops the tail of a long value, so a long note arrives in parts.
      yield* context.setSharing({ threadId: codexThread, projectMemory: true });
      yield* context.setNote({
        projectId,
        key: "long",
        text: "line of memory\n".repeat(600),
        updatedBy: "user",
      });
      const parts = (yield* context.forThread(codexThread)).filter((note) =>
        note.key.startsWith("project_memory_long"),
      );
      assert.isAbove(parts.length, 1);
      assert.isTrue(parts.every((note) => new TextEncoder().encode(note.text).length <= 4_000));
      yield* context.setNote({ projectId, key: "long", text: "", updatedBy: "user" });

      // The project chat is told its role and shown the project's other threads; one per project.
      yield* context.setSharing({ threadId: claudeThread, projectChat: true });
      const chatNotes = yield* context.forThread(claudeThread);
      assert.strictEqual(chatNotes[0]?.key, "project_chat_role");
      assert.include(chatNotes[1]?.text, codexThread);
      assert.notInclude(chatNotes[1]?.text, `id ${claudeThread}`);
      yield* context.setSharing({ threadId: codexThread, projectChat: true });
      assert.isFalse((yield* context.getSharing(claudeThread)).projectChat);
      assert.isTrue((yield* context.getSharing(codexThread)).projectChat);
      yield* context.setSharing({ threadId: codexThread, projectChat: false });
      assert.isFalse((yield* context.getSharing(codexThread)).projectChat);

      // Empty text deletes.
      yield* context.setNote({ projectId, key: "decisions", text: " ", updatedBy: "user" });
      assert.deepStrictEqual(
        (yield* context.listNotes(projectId)).notes.map((note) => note.key),
        ["reference"],
      );
    }),
  );
});
