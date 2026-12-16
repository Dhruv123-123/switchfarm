import {
  OrchestratorMcpFailure,
  ProjectId,
  ProjectMemoryKey,
  ProjectMemoryNote,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as ProjectContext from "../../../projectContext.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectContext.ProjectContextService,
  ],
};

const projectId = Schema.optionalKey(
  ProjectId.annotate({
    description: "Defaults to the calling thread's project. Outside clients must pass it.",
  }),
);

const ProjectMemoryReadTool = Tool.make("t3_project_memory_read", {
  ...shared,
  description:
    "Read the project's shared memory: notes that every agent in the project sees, whichever provider or thread it runs in. Read it before starting work in a project you did not start, and to see what other agents decided or learned. Pass `key` for one note.",
  parameters: Schema.Struct({ projectId, key: Schema.optionalKey(ProjectMemoryKey) }),
  success: Schema.Struct({ notes: Schema.Array(ProjectMemoryNote) }),
})
  .annotate(Tool.Title, "Read project memory")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const ProjectMemorySetTool = Tool.make("t3_project_memory_set", {
  ...shared,
  description:
    "Write one note of the project's shared memory, replacing the note with that `key`. Save what agents in other threads need: decisions and their reasons, the current plan, conventions, findings, where things live. Keep each note short and current, rewrite it instead of appending history, and never store secrets or chat transcripts. Empty `text` deletes the note. Pinned notes are shown to every agent on each turn; unpin long reference notes so they are read on demand.",
  parameters: Schema.Struct({
    projectId,
    key: ProjectMemoryKey,
    title: Schema.optionalKey(ProjectMemoryNote.fields.title),
    text: ProjectMemoryNote.fields.text,
    pinned: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({ note: Schema.NullOr(ProjectMemoryNote) }),
})
  .annotate(Tool.Title, "Write project memory")
  .annotate(Tool.Destructive, false);

export const ProjectMemoryToolkit = Toolkit.make(ProjectMemoryReadTool, ProjectMemorySetTool);
