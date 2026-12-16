import {
  OrchestratorMcpFailure,
  type ProjectContextError,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as ProjectContext from "../../../projectContext.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ProjectMemoryToolkit } from "./tools.ts";

const toFailure = (error: ProjectContextError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const resolveProject = Effect.fn("ProjectMemoryHandlers.resolveProject")(function* (
  requested: ProjectId | undefined,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const projectContext = yield* ProjectContext.ProjectContextService;
  if (requested !== undefined) return { projectId: requested, scope, projectContext };
  const own =
    scope.thread === undefined
      ? null
      : yield* projectContext
          .projectOfThread(scope.thread.threadId)
          .pipe(Effect.mapError(toFailure));
  if (own === null) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Pass projectId. Call t3_project_list to find it.",
    });
  }
  return { projectId: own, scope, projectContext };
});

export const layer = McpToolAccess.toLayer(ProjectMemoryToolkit, {
  t3_project_memory_read: McpToolAccess.reads(({ projectId, key }) =>
    Effect.gen(function* () {
      const resolved = yield* resolveProject(projectId);
      const { notes } = yield* resolved.projectContext
        .listNotes(resolved.projectId)
        .pipe(Effect.mapError(toFailure));
      return { notes: key === undefined ? notes : notes.filter((note) => note.key === key) };
    }),
  ),
  t3_project_memory_set: McpToolAccess.writes(
    ({ projectId, key, title, text, pinned }) =>
      Effect.gen(function* () {
        const resolved = yield* resolveProject(projectId);
        const note = yield* resolved.projectContext
          .setNote({
            projectId: resolved.projectId,
            key,
            title,
            text,
            pinned,
            updatedBy: resolved.scope.thread === undefined ? "client" : "agent",
            threadId: resolved.scope.thread?.threadId,
          })
          .pipe(Effect.mapError(toFailure));
        return { note };
      }),
    { linkedCallers: { refused: "change this environment's project memory" } },
  ),
});
