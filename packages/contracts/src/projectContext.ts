import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

// Project memory: notes every agent in a project can read and write, whichever provider runs it.
// A thread also may follow other threads, which shares their latest reply with its agent.

/** A note is resent to the model whenever it changes, so it stays small. */
export const PROJECT_MEMORY_NOTE_MAX_CHARS = 12_000;
export const PROJECT_MEMORY_MAX_NOTES = 40;
export const THREAD_FOLLOW_MAX = 8;

export const ProjectMemoryKey = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,47}$/),
).annotate({
  description:
    "Short stable name for the note, lowercase letters, digits, '-' and '_', such as 'decisions' or 'api-plan'.",
});
export type ProjectMemoryKey = typeof ProjectMemoryKey.Type;

export const ProjectMemoryAuthor = Schema.Literals(["user", "agent", "client"]);
export type ProjectMemoryAuthor = typeof ProjectMemoryAuthor.Type;

export const ProjectMemoryNote = Schema.Struct({
  projectId: ProjectId,
  key: ProjectMemoryKey,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  text: Schema.String.check(Schema.isMaxLength(PROJECT_MEMORY_NOTE_MAX_CHARS)),
  /** Pinned notes are sent to every agent in full; the rest are listed by title and read on demand. */
  pinned: Schema.Boolean,
  updatedBy: ProjectMemoryAuthor,
  /** The thread whose agent last wrote it. */
  updatedByThreadId: Schema.optional(ThreadId),
  updatedAt: IsoDateTime,
});
export type ProjectMemoryNote = typeof ProjectMemoryNote.Type;

export const ProjectMemoryListInput = Schema.Struct({ projectId: ProjectId });
export type ProjectMemoryListInput = typeof ProjectMemoryListInput.Type;

export const ProjectMemoryListResult = Schema.Struct({
  notes: ForwardCompatibleArray(ProjectMemoryNote),
});
export type ProjectMemoryListResult = typeof ProjectMemoryListResult.Type;

export const ProjectMemorySetInput = Schema.Struct({
  projectId: ProjectId,
  key: ProjectMemoryKey,
  title: Schema.optional(ProjectMemoryNote.fields.title),
  text: ProjectMemoryNote.fields.text,
  pinned: Schema.optional(Schema.Boolean),
});
export type ProjectMemorySetInput = typeof ProjectMemorySetInput.Type;

export const ProjectMemoryDeleteInput = Schema.Struct({
  projectId: ProjectId,
  key: ProjectMemoryKey,
});
export type ProjectMemoryDeleteInput = typeof ProjectMemoryDeleteInput.Type;

export const ProjectMemoryDeleteResult = Schema.Struct({ deleted: Schema.Boolean });
export type ProjectMemoryDeleteResult = typeof ProjectMemoryDeleteResult.Type;

/** What one thread's agent is shown from outside its own conversation. */
export const ThreadContextSharing = Schema.Struct({
  threadId: ThreadId,
  /** Off keeps the thread's agent from being sent project memory. It can still ask for it. */
  projectMemory: Schema.Boolean,
  /** Threads whose latest reply is shared with this thread's agent as it changes. */
  followThreadIds: Schema.Array(ThreadId).check(Schema.isMaxLength(THREAD_FOLLOW_MAX)),
  /** The project's one chat that is told to start, track and report on the project's threads. */
  projectChat: Schema.Boolean,
});
export type ThreadContextSharing = typeof ThreadContextSharing.Type;

export const ThreadContextSharingGetInput = Schema.Struct({ threadId: ThreadId });
export type ThreadContextSharingGetInput = typeof ThreadContextSharingGetInput.Type;

export const ThreadContextSharingSetInput = Schema.Struct({
  threadId: ThreadId,
  projectMemory: Schema.optional(Schema.Boolean),
  followThreadIds: Schema.optional(ThreadContextSharing.fields.followThreadIds),
  /** On makes this thread the project chat in place of the project's current one. */
  projectChat: Schema.optional(Schema.Boolean),
});
export type ThreadContextSharingSetInput = typeof ThreadContextSharingSetInput.Type;

export class ProjectContextError extends Schema.TaggedError<ProjectContextError>()(
  "ProjectContextError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
