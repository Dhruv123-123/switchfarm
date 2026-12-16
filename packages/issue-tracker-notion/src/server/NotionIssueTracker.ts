/**
 * A Notion database as an issue tracker. A scope is a data source id and an issue a row's page
 * id. Where a row stands is its Status property, closed when the option sits in the Complete
 * group; a database without one lists every row as open and offers no state to move to.
 */
import * as Effect from "effect/Effect";
import {
  type IssueActor,
  type IssueCapabilities,
  type IssueComment,
  type IssueState,
  type IssueViewerPermissions,
  type StandaloneIssueTrackerDescriptor,
} from "@t3tools/contracts";
import type {
  StandaloneIssueTrackerApi,
  TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";

import {
  blocksToMarkdown,
  plainText,
  richTextToMarkdown,
  textToParagraphBlocks,
  toRichText,
} from "./blocks.ts";
import * as NotionApi from "./NotionApi.ts";

const DESCRIPTOR: StandaloneIssueTrackerDescriptor = {
  tracker: NotionApi.KIND,
  displayName: "Notion",
  host: "notion.so",
  scopeNoun: "database",
  credential: {
    label: "Internal integration secret",
    helpUrl: "https://www.notion.so/profile/integrations",
  },
};

const HOSTS = new Set([
  "notion.so",
  "www.notion.so",
  "notion.com",
  "www.notion.com",
  "app.notion.com",
]);
/** A page URL names no database, so a link stands outside every binding and is read-only. */
const LINK_SCOPE = "page";
/** Nor does it reliably name a workspace; the secret reaching the page is the whole check. */
const LINK_WORKSPACE = "notion";

/** A Notion id as 32 lowercase hex digits, however it was dashed. */
export function normalizeId(value: string | null | undefined): string | null {
  const hex = (value ?? "").trim().replaceAll("-", "").toLowerCase();
  return /^[0-9a-f]{32}$/u.test(hex) ? hex : null;
}

/**
 * `https://www.notion.so/[<workspace>/]<Title>-<id>`, a bare id, or a row opened over its
 * database view, where the row is the `p` parameter and the path names the database.
 */
export function parseNotionIssueUrl(url: URL) {
  if (url.protocol !== "https:" || !HOSTS.has(url.hostname.toLowerCase())) return null;
  const segment = url.pathname.split("/").findLast((part) => part.length > 0) ?? "";
  const tail =
    /(?:^|-)([0-9a-f]{32})$/iu.exec(segment)?.[1] ??
    /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/iu.exec(segment)?.[1];
  const key = normalizeId(url.searchParams.get("p")) ?? normalizeId(tail);
  return key === null
    ? null
    : { host: DESCRIPTOR.host, workspace: LINK_WORKSPACE, scope: LINK_SCOPE, key };
}

/** No labels or assignees to write, no reactions, templates, change requests or history. */
const CAPABILITIES: IssueCapabilities = {
  create: true,
  edit: false,
  comment: true,
  labels: false,
  assignees: false,
  reactions: false,
  templates: false,
  linkedPullRequests: false,
  events: false,
  search: true,
};

const VIEWER_PERMISSIONS: IssueViewerPermissions = {
  setState: true,
  comment: true,
  edit: false,
  labels: false,
  assignees: false,
};

const NO_STATUS: IssueState = { category: "open", name: "No status" };
const OPEN: IssueState = { category: "open", name: "Open" };
/** A plain select has no groups, so its option's name is all that says a row is finished. */
const CLOSED_SELECT_NAME =
  /^(done|closed|completed?|resolved|shipped|archived|cancell?ed|won'?t (do|fix))$/iu;

export interface NotionWorkflow {
  /** The property's name, which is how a filter and a write address it. */
  readonly property: string;
  readonly type: "status" | "select";
  /** In board order. `option` is the name as Notion spells it, which a filter must match. */
  readonly states: ReadonlyArray<{
    readonly id: string;
    readonly option: string;
    readonly state: IssueState;
  }>;
}

/** The first Status property, else a select named Status or State. */
export function workflowOf(source: NotionApi.NotionDataSource): NotionWorkflow | null {
  const properties = Object.entries(source.properties);
  const status = properties.find(([, property]) => property.type === "status");
  const select = properties.find(
    ([name, property]) => property.type === "select" && /^(status|state)$/iu.test(name.trim()),
  );
  const toStates = (
    options: ReadonlyArray<NotionApi.NotionOption>,
    isClosed: (option: NotionApi.NotionOption) => boolean,
  ) =>
    options.flatMap((option) =>
      option.name.trim().length === 0
        ? []
        : [
            {
              id: option.id,
              option: option.name,
              state: {
                category: isClosed(option) ? ("closed" as const) : ("open" as const),
                name: option.name.trim(),
              },
            },
          ],
    );
  if (status !== undefined) {
    const [property, { status: config }] = status;
    const groups = config?.groups ?? [];
    const closed = new Set(
      (groups.find((group) => /^complete/iu.test(group.name.trim())) ?? groups.at(-1))?.option_ids,
    );
    const order = groups.flatMap((group) => group.option_ids);
    const rank = (option: NotionApi.NotionOption) => {
      const index = order.indexOf(option.id);
      return index === -1 ? order.length : index;
    };
    const options = (config?.options ?? []).toSorted((a, b) => rank(a) - rank(b));
    return {
      property,
      type: "status",
      states: toStates(options, (option) => closed.has(option.id)),
    };
  }
  if (select !== undefined) {
    const [property, { select: config }] = select;
    return {
      property,
      type: "select",
      states: toStates(config?.options ?? [], (option) =>
        CLOSED_SELECT_NAME.test(option.name.trim()),
      ),
    };
  }
  return null;
}

const firstOfType = (source: NotionApi.NotionDataSource, type: string) =>
  Object.entries(source.properties).find(([, property]) => property.type === type)?.[0];

/** The login is the name people read, or the id when the integration may not see names. */
function toActor(user: NotionApi.NotionUser): IssueActor {
  return {
    ...(user.type === "bot" ? { isBot: true } : {}),
    login: user.name?.trim() || user.id,
    name: user.name ?? null,
    avatarUrl: user.avatar_url ?? null,
  };
}

function displayKey(
  id: string,
  properties: Readonly<Record<string, NotionApi.NotionPropertyValue>>,
): string {
  for (const property of Object.values(properties)) {
    const number = property.unique_id?.number;
    if (number == null) continue;
    const prefix = property.unique_id?.prefix?.trim();
    return prefix ? `${prefix}-${number}` : `#${number}`;
  }
  return id.slice(0, 8);
}

function stateOf(page: NotionApi.NotionPage, workflow: NotionWorkflow | null): IssueState {
  if (workflow === null) return OPEN;
  const value = page.properties[workflow.property];
  const option = value?.status ?? value?.select;
  if (option == null) return NO_STATUS;
  return (
    workflow.states.find((candidate) => candidate.id === option.id)?.state ??
    (option.name.trim().length === 0 ? NO_STATUS : { category: "open", name: option.name.trim() })
  );
}

/** A row as an issue: its title, Status, first People and first Multi-select properties. */
export function toSummary(
  page: NotionApi.NotionPage,
  workflow: NotionWorkflow | null,
  commentCount = 0,
): TrackerIssueSummary {
  const values = Object.values(page.properties);
  const key = normalizeId(page.id) ?? page.id;
  const author = page.created_by;
  return {
    key,
    displayKey: displayKey(key, page.properties),
    title: plainText(values.find((value) => value.type === "title")?.title).trim() || "Untitled",
    url: page.url,
    // A page names its creator by id alone; an id is not worth showing as a person.
    author: author?.name?.trim() ? toActor(author) : null,
    state: stateOf(page, workflow),
    createdAt: page.created_time,
    updatedAt: page.last_edited_time,
    // Notion keeps no record of when a row reached a finished status.
    closedAt: null,
    assignees: (values.find((value) => value.type === "people")?.people ?? []).map(toActor),
    labels: (values.find((value) => value.type === "multi_select")?.multi_select ?? []).flatMap(
      (option) =>
        option.name.trim().length === 0 ? [] : [{ name: option.name.trim(), color: null }],
    ),
    commentCount,
  };
}

function toComment(comment: NotionApi.NotionComment): IssueComment {
  const name = comment.display_name?.resolved_name?.trim() || comment.created_by?.name?.trim();
  return {
    id: comment.id,
    author:
      comment.created_by == null && !name
        ? null
        : {
            ...(comment.created_by?.type === "bot" ? { isBot: true } : {}),
            login: name || comment.created_by!.id,
            name: name ?? null,
            avatarUrl: comment.created_by?.avatar_url ?? null,
          },
    body: richTextToMarkdown(comment.rich_text),
    createdAt: comment.created_time,
    url: null,
  };
}

export const make: Effect.Effect<StandaloneIssueTrackerApi, never, NotionApi.NotionApi> =
  Effect.gen(function* () {
    const notion = yield* NotionApi.NotionApi;

    const requireKey = (operation: string, key: string) => {
      const id = normalizeId(key);
      return id === null
        ? Effect.fail(
            NotionApi.fail(operation, "not-found", "That is not the id of a Notion page."),
          )
        : Effect.succeed(id);
    };

    /** The page a write names, refused unless it is a row of the bound database. */
    const requireRow = Effect.fn("NotionIssueTracker.requireRow")(function* (
      operation: string,
      input: { readonly scope: string; readonly key: string },
    ) {
      const id = yield* requireKey(operation, input.key);
      const page = yield* notion.page(id);
      const dataSourceId = page.parent?.data_source_id;
      if (dataSourceId === undefined || normalizeId(dataSourceId) !== normalizeId(input.scope)) {
        return yield* NotionApi.fail(
          operation,
          "failed",
          "That page is not a row of this project's Notion database.",
        );
      }
      return { id, page, dataSourceId };
    });

    const viewerId = (me: NotionApi.NotionBotUser) => me.bot?.owner?.user?.id ?? me.id;

    const api: StandaloneIssueTrackerApi = {
      kind: NotionApi.KIND,
      capabilities: CAPABILITIES,
      standalone: DESCRIPTOR,
      parseIssueUrl: parseNotionIssueUrl,

      probeCredential: (credential) =>
        Effect.all([notion.me(credential), notion.dataSources(credential)], {
          concurrency: 2,
        }).pipe(
          Effect.map(([me, sources]) => ({
            account:
              [me.name?.trim(), me.bot?.workspace_name?.trim()]
                .filter((part) => part)
                .join(" · ") || me.id,
            scopes: sources.map((source) => ({
              key: source.id,
              name: plainText(source.title).trim() || "Untitled",
            })),
          })),
        ),

      // The person a personal token belongs to; an internal integration is only its own bot.
      getViewer: () => notion.me().pipe(Effect.map(viewerId)),

      listIssues: Effect.fn("NotionIssueTracker.listIssues")(function* (input) {
        const nothing = { items: [], nextCursor: null };
        const source = yield* notion.dataSource(input.scope.trim());
        const workflow = workflowOf(source);
        const people = firstOfType(source, "people");
        const labels = firstOfType(source, "multi_select");
        const title = firstOfType(source, "title");
        const clauses: unknown[] = [];

        const finished = (workflow?.states ?? []).filter(
          (candidate) => candidate.state.category === "closed",
        );
        const status = (option: string, condition: "equals" | "does_not_equal") => ({
          property: workflow?.property,
          [workflow?.type ?? "status"]: { [condition]: option },
        });
        if (input.state === "closed") {
          if (finished.length === 0) return nothing;
          clauses.push({ or: finished.map((candidate) => status(candidate.option, "equals")) });
        } else if (input.state === "open") {
          // Named one by one: filtering on a status group needs a beta header.
          clauses.push(...finished.map((candidate) => status(candidate.option, "does_not_equal")));
        }

        if (input.involvement === "assigned") {
          if (people === undefined) return nothing;
          clauses.push({ property: people, people: { contains: input.viewer } });
        }
        // Notion keeps no index of who a page mentions.
        if (input.involvement === "mentioned") return nothing;
        const assigneeId = normalizeId(input.assignee);
        if (input.assignee !== undefined && people === undefined) return nothing;
        if (assigneeId !== null) {
          clauses.push({ property: people, people: { contains: input.assignee?.trim() } });
        }
        for (const label of input.labels ?? []) {
          if (labels === undefined) return nothing;
          clauses.push({ property: labels, multi_select: { contains: label } });
        }
        const text = input.query?.trim();
        if (text && title !== undefined) {
          clauses.push({ property: title, title: { contains: text } });
        }

        const page = yield* notion.query({
          dataSourceId: source.id,
          filter: clauses.length === 0 ? undefined : { and: clauses },
          sort: input.sort === "created" ? "created_time" : "last_edited_time",
          limit: input.limit,
          cursor: input.cursor,
        });
        // Notion filters on a person's id and only through a property, so an assignee given by
        // name and "created by me" are narrowed here, on the page already read: a page can come
        // back short while the cursor still leads to more.
        const assignee = assigneeId === null ? input.assignee?.trim().toLowerCase() : undefined;
        const kept = page.pages.filter(
          (row) => input.involvement !== "authored" || row.created_by?.id === input.viewer,
        );
        return {
          items: kept
            .map((row) => toSummary(row, workflow))
            .filter(
              (issue) =>
                assignee === undefined ||
                issue.assignees.some((actor) => actor.login.toLowerCase() === assignee),
            ),
          nextCursor: page.nextCursor,
        };
      }),

      getIssue: Effect.fn("NotionIssueTracker.getIssue")(function* (input) {
        const id = yield* requireKey("getIssue", input.key);
        const page = yield* notion.page(id);
        const parent = page.parent?.data_source_id;
        const [source, content, conversation] = yield* Effect.all(
          [
            parent === undefined ? Effect.succeed(null) : notion.dataSource(parent),
            notion.blocks(id),
            // Reading comments is a capability an integration is created without.
            notion.comments({ pageId: id }).pipe(
              Effect.catchIf(
                (error) => error.reason === "failed",
                () => Effect.succeed(null),
              ),
            ),
          ],
          { concurrency: 3 },
        );
        const workflow = source === null ? null : workflowOf(source);
        const body = blocksToMarkdown(content.blocks);
        return {
          ...toSummary(page, workflow, conversation?.comments.length ?? 0),
          body: content.truncated ? `${body}\n\n_The rest of this page is in Notion._` : body,
          viewer: null,
          viewerPermissions: VIEWER_PERMISSIONS,
          states: (workflow?.states ?? []).map((candidate) => candidate.state),
          comments: (conversation?.comments ?? []).map(toComment),
          commentsCursor: conversation?.nextCursor ?? null,
          ...(conversation === null ? { commentsUnavailable: true } : {}),
          events: [],
          linkedPullRequests: [],
        };
      }),

      getComments: Effect.fn("NotionIssueTracker.getComments")(function* (input) {
        const id = yield* requireKey("getComments", input.key);
        const page = yield* notion.comments({ pageId: id, cursor: input.cursor });
        return { comments: page.comments.map(toComment), nextCursor: page.nextCursor };
      }),

      create: Effect.fn("NotionIssueTracker.create")(function* (input) {
        const source = yield* notion.dataSource(input.scope.trim());
        const title = firstOfType(source, "title");
        if (title === undefined) {
          return yield* NotionApi.fail("create", "failed", "This Notion database has no title.");
        }
        const created = yield* notion.createPage({
          dataSourceId: source.id,
          properties: { [title]: { title: toRichText(input.title) } },
          children: textToParagraphBlocks(input.body),
        });
        const key = normalizeId(created.id) ?? created.id;
        return {
          key,
          displayKey: displayKey(key, created.properties ?? {}),
          url: created.url ?? `https://www.${DESCRIPTOR.host}/${key}`,
        };
      }),

      comment: Effect.fn("NotionIssueTracker.comment")(function* (input) {
        const { id } = yield* requireRow("comment", input);
        yield* notion.addComment(id, toRichText(input.body.trim()));
      }),

      setState: Effect.fn("NotionIssueTracker.setState")(function* (input) {
        const { id, page, dataSourceId } = yield* requireRow("setState", input);
        const workflow = workflowOf(yield* notion.dataSource(dataSourceId));
        if (workflow === null) {
          return yield* NotionApi.fail(
            "setState",
            "failed",
            "This Notion database has no Status property to change.",
          );
        }
        const wanted = workflow.states.find(
          (candidate) => candidate.state.name === input.state.trim(),
        );
        if (wanted === undefined) {
          return yield* NotionApi.fail(
            "setState",
            "failed",
            `"${workflow.property}" has no option "${input.state}". It has: ${workflow.states.map((candidate) => candidate.state.name).join(", ")}.`,
          );
        }
        const current = page.properties[workflow.property];
        if ((current?.status ?? current?.select)?.id === wanted.id) return;
        yield* notion.updatePage(id, {
          [workflow.property]: { [workflow.type]: { id: wanted.id } },
        });
      }),
    };
    return api;
  });
