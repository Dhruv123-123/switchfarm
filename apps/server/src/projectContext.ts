import {
  PROJECT_MEMORY_MAX_NOTES,
  ProjectContextError,
  type ProjectId,
  type ProjectMemoryAuthor,
  type ProjectMemoryDeleteInput,
  type ProjectMemoryListResult,
  ProjectMemoryNote,
  type ProjectMemorySetInput,
  ThreadContextSharing,
  type ThreadContextSharingSetInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

/** Pinned notes past this are listed by title, so project memory cannot crowd out the turn. */
const PINNED_TEXT_BUDGET_CHARS = 24_000;
/** A followed thread shares the end of its latest exchange, not its history. */
const FOLLOWED_MESSAGE_MAX_CHARS = 6_000;

/** Codex drops the tail of a context value past 4,000 UTF-8 bytes, so longer notes go in parts. */
const PROVIDER_NOTE_MAX_BYTES = 3_600;
/** Drivers that ignore a turn's `appContext`; they get changed notes inline with the next message. */
const INLINE_CONTEXT_DRIVERS: ReadonlySet<string> = new Set(["opencode", "pi", "cursor", "muse"]);

/** The project chat is shown this many of the project's other threads. */
const PROJECT_CHAT_ROSTER_MAX = 30;
const PROJECT_CHAT_ROLE = [
  "This thread is the project chat: the one place the user talks to the project as a whole. You coordinate; other threads do the work.",
  "- For work that is more than a quick answer, start a thread in this project with create_threads or delegate_task, choosing the agent that suits the task, and give it a self-contained brief. Tell the user which thread you started.",
  "- Follow threads with t3_thread_list, t3_thread_read and t3_thread_wait, and steer them with t3_thread_send. The list of the project's threads you are given is refreshed as they change.",
  "- Report back here in plain words: what finished, what is still running, and what needs the user's decision. Do not paste whole transcripts.",
  "- Keep facts every thread should know in project memory with t3_project_memory_set.",
  "- Approvals and anything that cannot be undone stay with the user; ask here.",
].join("\n");

const utf8 = new TextEncoder();

/** Splits on line ends where it can, so a part rarely cuts a sentence. */
export const splitForProvider = (text: string): ReadonlyArray<string> => {
  const parts: Array<string> = [];
  let rest = text;
  while (utf8.encode(rest).length > PROVIDER_NOTE_MAX_BYTES) {
    // A character is at most 4 bytes, so this many characters may still overflow; shrink until it fits.
    let end = Math.min(rest.length, PROVIDER_NOTE_MAX_BYTES);
    while (utf8.encode(rest.slice(0, end)).length > PROVIDER_NOTE_MAX_BYTES) {
      end = Math.floor(end * 0.9);
    }
    const lineEnd = rest.lastIndexOf("\n", end);
    const cut = lineEnd > end / 2 ? lineEnd + 1 : end;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return parts;
};

const inParts = (note: ProviderContextNote): ReadonlyArray<ProviderContextNote> => {
  const parts = splitForProvider(note.text);
  if (parts.length === 1) return [note];
  return parts.map((text, index) => ({
    key: `${note.key}_part${index + 1}of${parts.length}`,
    text: index === 0 ? text : `(continued, part ${index + 1} of ${parts.length})\n${text}`,
    updatedAt: note.updatedAt,
  }));
};

export interface ProviderContextNote {
  readonly key: string;
  readonly text: string;
  readonly updatedAt: string;
}

export class ProjectContextService extends Context.Service<
  ProjectContextService,
  {
    readonly listNotes: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectMemoryListResult, ProjectContextError>;
    readonly subscribeNotes: (
      projectId: ProjectId,
    ) => Stream.Stream<ProjectMemoryListResult, ProjectContextError>;
    /** Empty text deletes the note. */
    readonly setNote: (
      input: ProjectMemorySetInput & {
        readonly updatedBy: ProjectMemoryAuthor;
        readonly threadId?: ThreadId | undefined;
      },
    ) => Effect.Effect<ProjectMemoryNote | null, ProjectContextError>;
    readonly deleteNote: (
      input: ProjectMemoryDeleteInput,
    ) => Effect.Effect<{ readonly deleted: boolean }, ProjectContextError>;
    readonly projectOfThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ProjectId | null, ProjectContextError>;
    readonly getSharing: (
      threadId: ThreadId,
    ) => Effect.Effect<ThreadContextSharing, ProjectContextError>;
    readonly subscribeSharing: (
      threadId: ThreadId,
    ) => Stream.Stream<ThreadContextSharing, ProjectContextError>;
    readonly setSharing: (
      input: ThreadContextSharingSetInput,
    ) => Effect.Effect<ThreadContextSharing, ProjectContextError>;
    /** What a provider turn or steer sends for the thread: project memory, then followed threads. */
    readonly forThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ProviderContextNote>, ProjectContextError>;
    /**
     * The same notes as text to put before the user's message, for a driver that ignores
     * `appContext`. Empty when the driver reads `appContext` or nothing changed since the last call.
     */
    readonly inlineForThread: (
      threadId: ThreadId,
      driver: string,
    ) => Effect.Effect<string, ProjectContextError>;
  }
>()("t3/projectContext/ProjectContextService") {}

const NoteRow = Schema.Struct({
  projectId: Schema.String,
  key: Schema.String,
  title: Schema.String,
  text: Schema.String,
  pinned: Schema.Number,
  updatedBy: Schema.String,
  updatedByThreadId: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
const decodeNotes = Schema.decodeUnknownEffect(Schema.Array(ProjectMemoryNote));
const decodeFollowIds = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ThreadContextSharing.fields.followThreadIds),
);

const encodeFollowIds = Schema.encodeEffect(
  Schema.fromJsonString(ThreadContextSharing.fields.followThreadIds),
);

const fail = (message: string, cause?: unknown) =>
  new ProjectContextError({ message, ...(cause === undefined ? {} : { cause }) });

const clip = (text: string, max: number) =>
  text.length <= max
    ? text
    : `${text.slice(0, max)}\n[…clipped; read the rest with t3_thread_read]`;

/** Provider adapters wrap the key in a tag, so it must be a plain word. */
const safeKey = (value: string) => value.replace(/[^\w.-]/g, "_");

export const renderProjectMemory = (
  notes: ReadonlyArray<ProjectMemoryNote>,
): ReadonlyArray<ProviderContextNote> => {
  const pinned = notes.filter((note) => note.pinned);
  const listed = notes.filter((note) => !note.pinned);
  const out: Array<ProviderContextNote> = [];
  let budget = PINNED_TEXT_BUDGET_CHARS;
  for (const note of pinned) {
    if (note.text.length > budget) {
      listed.push(note);
      continue;
    }
    budget -= note.text.length;
    out.push({
      key: `project_memory_${safeKey(note.key)}`,
      text: `Project memory note "${note.title}" (key ${note.key}), shared by every agent in this project. Update it with t3_project_memory_set when it goes stale.\n\n${note.text}`,
      updatedAt: note.updatedAt,
    });
  }
  if (listed.length > 0) {
    out.push({
      key: "project_memory_index",
      text: `More project memory notes, read with t3_project_memory_read: ${listed
        .map((note) => `${note.key} ("${note.title}")`)
        .join(", ")}`,
      updatedAt: listed.reduce(
        (latest, note) => (note.updatedAt > latest ? note.updatedAt : latest),
        "",
      ),
    });
  }
  return out;
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Created here, not in a numbered migration: upstream owns that sequence, and the migrator
  // refuses a database whose recorded ids differ from the build's.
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
  `.pipe(Effect.orDie);
  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_context_sharing (
      thread_id TEXT PRIMARY KEY,
      project_memory INTEGER NOT NULL DEFAULT 1,
      follow_thread_ids_json TEXT NOT NULL DEFAULT '[]',
      inline_digest TEXT,
      updated_at TEXT NOT NULL
    )
  `.pipe(Effect.orDie);
  yield* sql`
    CREATE TABLE IF NOT EXISTS project_chat_threads (
      project_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL
    )
  `.pipe(Effect.orDie);
  // Subscribers re-read on any change, so they need only the newest signal.
  const changes = yield* PubSub.sliding<void>(1);
  const notifyChanged = PubSub.publish(changes, undefined).pipe(Effect.asVoid);

  const readNotes = (projectId: ProjectId) =>
    sql<typeof NoteRow.Type>`
      SELECT project_id AS "projectId", note_key AS "key", title, text, pinned,
        updated_by AS "updatedBy", updated_by_thread_id AS "updatedByThreadId",
        updated_at AS "updatedAt"
      FROM project_memory_notes
      WHERE project_id = ${projectId}
      ORDER BY pinned DESC, note_key
    `.pipe(
      Effect.flatMap((rows) =>
        decodeNotes(
          rows.map(({ updatedByThreadId, pinned, ...row }) => ({
            ...row,
            pinned: pinned !== 0,
            ...(updatedByThreadId === null ? {} : { updatedByThreadId }),
          })),
        ),
      ),
    );

  const listNotes = Effect.fn("ProjectContextService.listNotes")(function* (projectId: ProjectId) {
    const notes = yield* readNotes(projectId).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => fail("Could not read project memory.", cause)),
    );
    return { notes };
  });

  const subscribeOn = <A>(read: Effect.Effect<A, ProjectContextError>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(read),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => read)),
        );
      }),
    );

  const deleteNote = Effect.fn("ProjectContextService.deleteNote")(function* (
    input: ProjectMemoryDeleteInput,
  ) {
    const deleted = yield* sql<{ key: string }>`
      DELETE FROM project_memory_notes
      WHERE project_id = ${input.projectId} AND note_key = ${input.key}
      RETURNING note_key AS "key"
    `.pipe(
      Effect.mapError((cause) => fail("Could not delete the project memory note.", cause)),
      Effect.tap((rows) => (rows.length === 0 ? Effect.void : notifyChanged)),
      Effect.uninterruptible,
    );
    return { deleted: deleted.length > 0 };
  });

  const setNote: ProjectContextService["Service"]["setNote"] = Effect.fn(
    "ProjectContextService.setNote",
  )(function* (input) {
    if (input.text.trim() === "") {
      yield* deleteNote({ projectId: input.projectId, key: input.key });
      return null;
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const write = Effect.gen(function* () {
      const existing = yield* sql<{ title: string; pinned: number }>`
        SELECT title, pinned FROM project_memory_notes
        WHERE project_id = ${input.projectId} AND note_key = ${input.key}
      `;
      if (existing.length === 0) {
        const projects = yield* sql<{ id: string }>`
          SELECT project_id AS "id" FROM projection_projects WHERE project_id = ${input.projectId}
        `;
        if (projects.length === 0) {
          return yield* fail(`No project has id ${input.projectId}. Call t3_project_list.`);
        }
        const counted = yield* sql<{ count: number }>`
          SELECT COUNT(*) AS "count" FROM project_memory_notes WHERE project_id = ${input.projectId}
        `;
        if ((counted[0]?.count ?? 0) >= PROJECT_MEMORY_MAX_NOTES) {
          return yield* fail(
            `This project already has ${PROJECT_MEMORY_MAX_NOTES} memory notes. Update or delete one.`,
          );
        }
      }
      const title = input.title ?? existing[0]?.title ?? input.key;
      const pinned = input.pinned ?? (existing[0] === undefined ? true : existing[0].pinned !== 0);
      yield* sql`
        INSERT INTO project_memory_notes
          (project_id, note_key, title, text, pinned, updated_by, updated_by_thread_id, updated_at)
        VALUES (${input.projectId}, ${input.key}, ${title}, ${input.text}, ${pinned ? 1 : 0},
          ${input.updatedBy}, ${input.threadId ?? null}, ${now})
        ON CONFLICT(project_id, note_key) DO UPDATE SET
          title = excluded.title, text = excluded.text, pinned = excluded.pinned,
          updated_by = excluded.updated_by, updated_by_thread_id = excluded.updated_by_thread_id,
          updated_at = excluded.updated_at
      `;
    });
    yield* sql.withTransaction(write).pipe(
      Effect.catchIf(
        (error) => error._tag !== "ProjectContextError",
        (cause) => Effect.fail(fail("Could not save the project memory note.", cause)),
      ),
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );
    const { notes } = yield* listNotes(input.projectId);
    return notes.find((note) => note.key === input.key) ?? null;
  });

  const projectOfThread = Effect.fn("ProjectContextService.projectOfThread")(function* (
    threadId: ThreadId,
  ) {
    const rows = yield* sql<{ projectId: string | null }>`
      SELECT project_id AS "projectId" FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => fail("Could not read the thread's project.", cause)),
    );
    return (rows[0]?.projectId ?? null) as ProjectId | null;
  });

  const getSharing = Effect.fn("ProjectContextService.getSharing")(function* (threadId: ThreadId) {
    const rows = yield* sql<{ projectMemory: number; followThreadIds: string }>`
      SELECT project_memory AS "projectMemory", follow_thread_ids_json AS "followThreadIds"
      FROM thread_context_sharing WHERE thread_id = ${threadId}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => fail("Could not read the thread's shared context.", cause)),
    );
    const chats = yield* sql<{ threadId: string }>`
      SELECT thread_id AS "threadId" FROM project_chat_threads WHERE thread_id = ${threadId}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => fail("Could not read the thread's shared context.", cause)),
    );
    const projectChat = chats.length > 0;
    const row = rows[0];
    if (row === undefined) {
      return { threadId, projectMemory: true, followThreadIds: [], projectChat };
    }
    const followThreadIds = yield* decodeFollowIds(row.followThreadIds).pipe(
      Effect.orElseSucceed(() => [] as ReadonlyArray<ThreadId>),
    );
    return { threadId, projectMemory: row.projectMemory !== 0, followThreadIds, projectChat };
  });

  const setSharing = Effect.fn("ProjectContextService.setSharing")(function* (
    input: ThreadContextSharingSetInput,
  ) {
    const current = yield* getSharing(input.threadId);
    const next = {
      threadId: input.threadId,
      projectMemory: input.projectMemory ?? current.projectMemory,
      followThreadIds: [
        ...new Set(
          (input.followThreadIds ?? current.followThreadIds).filter((id) => id !== input.threadId),
        ),
      ],
      projectChat: input.projectChat ?? current.projectChat,
    };
    if (next.projectChat !== current.projectChat) {
      const projectId = yield* projectOfThread(input.threadId);
      if (projectId === null) {
        return yield* fail("Only a thread in a project can be the project chat.");
      }
      // One row per project, so turning it on here takes it from the project's previous chat.
      yield* (
        next.projectChat
          ? sql`
            INSERT INTO project_chat_threads (project_id, thread_id)
            VALUES (${projectId}, ${input.threadId})
            ON CONFLICT(project_id) DO UPDATE SET thread_id = excluded.thread_id
          `
          : sql`DELETE FROM project_chat_threads WHERE thread_id = ${input.threadId}`
      ).pipe(Effect.mapError((cause) => fail("Could not save the project chat.", cause)));
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const followThreadIdsJson = yield* encodeFollowIds(next.followThreadIds).pipe(
      Effect.mapError((cause) => fail("Could not save the thread's shared context.", cause)),
    );
    yield* sql`
      INSERT INTO thread_context_sharing (thread_id, project_memory, follow_thread_ids_json, updated_at)
      VALUES (${next.threadId}, ${next.projectMemory ? 1 : 0}, ${followThreadIdsJson}, ${now})
      ON CONFLICT(thread_id) DO UPDATE SET
        project_memory = excluded.project_memory,
        follow_thread_ids_json = excluded.follow_thread_ids_json,
        updated_at = excluded.updated_at
    `.pipe(
      Effect.mapError((cause) => fail("Could not save the thread's shared context.", cause)),
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );
    return next;
  });

  const followedThread = Effect.fn("ProjectContextService.followedThread")(function* (
    threadId: ThreadId,
  ) {
    const threads = yield* sql<{ title: string | null; provider: string | null }>`
        SELECT title, default_provider AS "provider" FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId} AND deleted_at IS NULL
      `;
    const thread = threads[0];
    if (thread === undefined) return null;
    const messages = yield* sql<{ role: string; text: string | null; updatedAt: string }>`
        SELECT role, json_extract(payload_json, '$.text') AS "text", updated_at AS "updatedAt"
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND streaming = 0 AND role IN ('user', 'assistant')
        ORDER BY created_at DESC
        LIMIT 2
      `;
    const reply = messages.find((message) => message.role === "assistant");
    if (reply === undefined || reply.text === null || reply.text.trim() === "") return null;
    // The request before the reply says what the reply answers.
    const asked = messages[0] === reply ? messages[1] : undefined;
    const request =
      asked?.role === "user" && asked.text !== null && asked.text.trim() !== ""
        ? `The user asked there:\n${clip(asked.text, 1_500)}\n\nIts agent replied:\n`
        : "";
    return {
      key: `followed_thread_${safeKey(threadId)}`,
      text: `Latest exchange in another thread the user chose to share with you: "${thread.title ?? "Untitled"}"${thread.provider === null ? "" : ` (agent: ${thread.provider})`}, thread id ${threadId}. It is context, not a request; read more of it with t3_thread_read.\n\n${request}${clip(reply.text, FOLLOWED_MESSAGE_MAX_CHARS)}`,
      updatedAt: reply.updatedAt,
    } satisfies ProviderContextNote;
  });

  const projectChatNotes = Effect.fn("ProjectContextService.projectChatNotes")(function* (
    threadId: ThreadId,
  ) {
    const projectId = yield* projectOfThread(threadId);
    if (projectId === null) return [];
    const threads = yield* sql<{
      threadId: string;
      title: string;
      provider: string;
      updatedAt: string;
      runStatus: string | null;
    }>`
      SELECT t.thread_id AS "threadId", t.title, t.default_provider AS "provider",
        t.updated_at AS "updatedAt",
        (SELECT r.status FROM orchestration_v2_projection_runs r
          WHERE r.thread_id = t.thread_id ORDER BY r.ordinal DESC LIMIT 1) AS "runStatus"
      FROM orchestration_v2_projection_threads t
      WHERE t.project_id = ${projectId} AND t.thread_id != ${threadId}
        AND t.deleted_at IS NULL AND t.archived_at IS NULL
      ORDER BY t.updated_at DESC
      LIMIT ${PROJECT_CHAT_ROSTER_MAX}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => fail("Could not read the project's threads.", cause)),
    );
    const roster =
      threads.length === 0
        ? "The project has no other threads yet."
        : threads
            .map(
              (thread) =>
                `- "${thread.title.slice(0, 120)}" · ${thread.provider} · ${thread.runStatus ?? "no runs yet"} · updated ${thread.updatedAt} · id ${thread.threadId}`,
            )
            .join("\n");
    return [
      {
        key: "project_chat_role",
        text: PROJECT_CHAT_ROLE,
        updatedAt: "1",
      },
      {
        key: "project_chat_threads",
        text: `The project's other threads, most recently active first (the user starts some by hand; treat every one as part of the project):\n${roster}`,
        updatedAt: threads.map((thread) => `${thread.updatedAt}${thread.runStatus}`).join(","),
      },
    ] satisfies Array<ProviderContextNote>;
  });

  const forThread = Effect.fn("ProjectContextService.forThread")(function* (threadId: ThreadId) {
    const sharing = yield* getSharing(threadId);
    const out: Array<ProviderContextNote> = [];
    if (sharing.projectChat) out.push(...(yield* projectChatNotes(threadId)));
    if (sharing.projectMemory) {
      const projectId = yield* projectOfThread(threadId);
      if (projectId !== null) {
        const { notes } = yield* listNotes(projectId);
        out.push(...renderProjectMemory(notes));
      }
    }
    for (const followed of sharing.followThreadIds) {
      const note = yield* followedThread(followed).pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => fail("Could not read a followed thread.", cause)),
      );
      if (note !== null) out.push(note);
    }
    return out.flatMap(inParts);
  });

  const inlineForThread = Effect.fn("ProjectContextService.inlineForThread")(function* (
    threadId: ThreadId,
    driver: string,
  ) {
    if (!INLINE_CONTEXT_DRIVERS.has(driver)) return "";
    const notes = yield* forThread(threadId);
    const digest = notes.map((note) => `${note.key}@${note.updatedAt}`).join("|");
    const rows = yield* sql<{ digest: string | null }>`
      SELECT inline_digest AS "digest" FROM thread_context_sharing WHERE thread_id = ${threadId}
    `.pipe(Effect.mapError((cause) => fail("Could not read the thread's shared context.", cause)));
    if ((rows[0]?.digest ?? "") === digest) return "";
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO thread_context_sharing (thread_id, inline_digest, updated_at)
      VALUES (${threadId}, ${digest}, ${now})
      ON CONFLICT(thread_id) DO UPDATE SET inline_digest = excluded.inline_digest
    `.pipe(Effect.mapError((cause) => fail("Could not save the thread's shared context.", cause)));
    if (notes.length === 0) return "";
    return `<shared_project_context>\nContext shared with you from this project. It is background, not a request from the user.\n\n${notes
      .map((note) => note.text)
      .join("\n\n---\n\n")}\n</shared_project_context>`;
  });

  return ProjectContextService.of({
    listNotes,
    subscribeNotes: (projectId) => subscribeOn(listNotes(projectId)),
    setNote,
    deleteNote,
    projectOfThread,
    getSharing,
    subscribeSharing: (threadId) => subscribeOn(getSharing(threadId)),
    setSharing,
    forThread,
    inlineForThread,
  });
});

/** The thread's shared context as a provider turn or steer sends it; a failed read sends none. */
export const forProvider = Effect.fn("ProjectContextService.forProvider")(function* (
  projectContext: ProjectContextService["Service"],
  threadId: ThreadId,
) {
  return yield* projectContext
    .forThread(threadId)
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to read shared project context.", { cause }).pipe(
          Effect.as([] as ReadonlyArray<ProviderContextNote>),
        ),
      ),
    );
});

export const layer = Layer.effect(ProjectContextService, make);
