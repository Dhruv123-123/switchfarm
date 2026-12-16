import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpClient, HttpClientResponse } from "effect/http";
import type {
  IssueTrackerCredential,
  StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as NotionApi from "./NotionApi.ts";
import * as NotionIssueTracker from "./NotionIssueTracker.ts";
import { parseNotionIssueUrl, toSummary, workflowOf } from "./NotionIssueTracker.ts";

const STORED: IssueTrackerCredential = { token: "ntn_stored", fields: {} };

const SOURCE_ID = "11111111-2222-3333-4444-555555555555";
const PAGE_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const PAGE_KEY = "aaaaaaaabbbbccccddddeeeeeeeeeeee";
const THEO = { object: "user", id: "99999999-0000-0000-0000-000000000001", name: "Theo" };

const option = (id: string, name: string) => ({ id, name, color: "default" });
const SOURCE = {
  object: "data_source",
  id: SOURCE_ID,
  title: [{ plain_text: "Tasks" }],
  properties: {
    Name: { id: "title", type: "title", title: {} },
    Stage: {
      id: "st",
      type: "status",
      status: {
        // Notion lists options in creation order; the groups carry the board's order.
        options: [
          option("o-done", "Done"),
          option("o-todo", "Not started"),
          option("o-wip", "Doing"),
        ],
        groups: [
          { id: "g1", name: "To-do", option_ids: ["o-todo"] },
          { id: "g2", name: "In progress", option_ids: ["o-wip"] },
          { id: "g3", name: "Complete", option_ids: ["o-done"] },
        ],
      },
    },
    Owner: { id: "ow", type: "people", people: {} },
    Tags: { id: "tg", type: "multi_select", multi_select: { options: [option("t1", "bug")] } },
    Ref: { id: "id", type: "unique_id", unique_id: { prefix: "TASK" } },
  },
};

const page = (properties: Record<string, unknown> = {}, extra: object = {}) => ({
  object: "page",
  id: PAGE_ID,
  created_time: "2026-07-01T10:00:00.000Z",
  last_edited_time: "2026-07-02T10:00:00.000Z",
  created_by: { object: "user", id: "99999999-0000-0000-0000-000000000002" },
  in_trash: false,
  parent: { type: "data_source_id", data_source_id: SOURCE_ID, database_id: "db" },
  url: `https://www.notion.so/Fix-login-${PAGE_KEY}`,
  properties: {
    Name: { id: "title", type: "title", title: [{ plain_text: "Fix login" }] },
    Stage: { id: "st", type: "status", status: option("o-wip", "Doing") },
    Owner: { id: "ow", type: "people", people: [THEO] },
    Tags: { id: "tg", type: "multi_select", multi_select: [option("t1", "bug")] },
    Ref: { id: "id", type: "unique_id", unique_id: { prefix: "TASK", number: 7 } },
    ...properties,
  },
  ...extra,
});

const list = (results: ReadonlyArray<unknown>, next: string | null = null) => ({
  object: "list",
  results,
  has_more: next !== null,
  next_cursor: next,
});

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly authorization: string | undefined;
  readonly version: string | undefined;
  readonly body: unknown;
}

/** Answers each request by `METHOD /path`, the way api.notion.com would. */
function fakeNotion(
  answers: Record<string, (seen: Seen) => unknown>,
  stored: IssueTrackerCredential | null = STORED,
) {
  const requests: Seen[] = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const url = new URL(request.url);
        for (const [key, value] of request.urlParams.params) {
          if (typeof value === "string") url.searchParams.append(key, value);
        }
        const body = request.body;
        const seen: Seen = {
          method: request.method,
          path: url.pathname,
          query: url.searchParams,
          authorization: request.headers.authorization,
          version: request.headers["notion-version"],
          body: body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(body.body)) : null,
        };
        requests.push(seen);
        const answer = answers[`${seen.method} ${seen.path}`];
        const answered = answer?.(seen);
        const response =
          answered instanceof Response
            ? answered
            : answer === undefined
              ? Response.json(
                  { object: "error", status: 400, message: `No answer for ${seen.path}` },
                  { status: 400 },
                )
              : Response.json(answered);
        return HttpClientResponse.fromWeb(request, response);
      }),
    ),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: { get: () => Effect.succeed(Option.fromNullishOr(stored)) },
    }),
  );
  // Every write this tracker declares is implemented; the type says so for the calls below.
  const tracker = NotionIssueTracker.make.pipe(
    Effect.map(
      (api) =>
        api as StandaloneIssueTrackerApi &
          Required<Pick<StandaloneIssueTrackerApi, "create" | "comment" | "setState">>,
    ),
    Effect.provide(NotionApi.layer.pipe(Layer.provide(Layer.merge(http, host)))),
  );
  return { tracker, requests };
}

const target = { cwd: "/w/web", host: "notion.so", scope: SOURCE_ID };
const listInput = {
  ...target,
  state: "open",
  involvement: "all",
  limit: 30,
  sort: "updated",
} as const;

describe("parseNotionIssueUrl", () => {
  it.each([
    [`https://www.notion.so/acme/Fix-login-${PAGE_KEY}?pvs=4`, PAGE_KEY],
    [`https://notion.so/${PAGE_KEY}`, PAGE_KEY],
    [`https://app.notion.com/p/${PAGE_ID}`, PAGE_KEY],
    // A row peeked over its database view: the path is the database, `p` the row.
    [
      `https://www.notion.com/acme/${"f".repeat(32)}?v=${"0".repeat(32)}&p=${PAGE_KEY}&pm=s`,
      PAGE_KEY,
    ],
    ["https://www.notion.so/acme/Roadmap", null],
    [`https://evil.example/Fix-login-${PAGE_KEY}`, null],
    [`http://www.notion.so/${PAGE_KEY}`, null],
  ])("%s", (url, key) => {
    expect(parseNotionIssueUrl(new URL(url))?.key ?? null).toBe(key);
  });
});

describe("row mapping", () => {
  const decoded = (value: unknown) => value as never;

  it("reads a row's title, status, people and tags as an issue", () => {
    const workflow = workflowOf(decoded(SOURCE));
    expect(workflow?.states.map((candidate) => candidate.state)).toEqual([
      { category: "open", name: "Not started" },
      { category: "open", name: "Doing" },
      { category: "closed", name: "Done" },
    ]);
    expect(toSummary(decoded(page()), workflow)).toMatchObject({
      key: PAGE_KEY,
      displayKey: "TASK-7",
      title: "Fix login",
      state: { category: "open", name: "Doing" },
      // The creator comes as an id alone, which is not shown as a person.
      author: null,
      assignees: [{ login: "Theo", name: "Theo", avatarUrl: null }],
      labels: [{ name: "bug", color: null }],
    });
    expect(
      toSummary(
        decoded(
          page({
            Stage: { type: "status", status: null },
            Ref: { type: "unique_id", unique_id: null },
          }),
        ),
        workflow,
      ),
    ).toMatchObject({ displayKey: "aaaaaaaa", state: { category: "open", name: "No status" } });
  });

  it("falls back to a select named Status, closed by its option's name", () => {
    const workflow = workflowOf(
      decoded({
        id: SOURCE_ID,
        properties: {
          Priority: { id: "p", type: "select", select: { options: [option("p1", "High")] } },
          status: {
            id: "s",
            type: "select",
            select: { options: [option("s1", "Backlog"), option("s2", "Done")] },
          },
        },
      }),
    );
    expect(workflow).toMatchObject({ property: "status", type: "select" });
    expect(workflow?.states.map((candidate) => candidate.state.category)).toEqual([
      "open",
      "closed",
    ]);
  });
});

describe("NotionIssueTracker", () => {
  it.effect("vets a secret and lists the data sources shared with it", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeNotion(
        {
          "GET /v1/users/me": () => ({
            object: "user",
            id: "bot",
            type: "bot",
            name: "T3",
            bot: { owner: { type: "workspace", workspace: true }, workspace_name: "Acme" },
          }),
          "POST /v1/search": () => list([SOURCE]),
        },
        null,
      );
      const api = yield* tracker;
      const probe = yield* api.probeCredential({ token: "ntn_new", fields: {} });
      expect(probe).toEqual({ account: "T3 · Acme", scopes: [{ key: SOURCE_ID, name: "Tasks" }] });
      expect(requests.map((seen) => [seen.authorization, seen.version])).toEqual([
        ["Bearer ntn_new", "2026-03-11"],
        ["Bearer ntn_new", "2026-03-11"],
      ]);
      expect(requests[1]?.body).toMatchObject({
        filter: { property: "object", value: "data_source" },
      });
    }),
  );

  it.effect("lists open rows by excluding each finished status, and passes the cursor on", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeNotion({
        [`GET /v1/data_sources/${SOURCE_ID}`]: () => SOURCE,
        [`POST /v1/data_sources/${SOURCE_ID}/query`]: () => list([page()], "cursor-2"),
      });
      const api = yield* tracker;
      const result = yield* api.listIssues({
        ...listInput,
        query: "login",
        labels: ["bug"],
        cursor: "cursor-1",
      });
      expect(result.items.map((issue) => issue.title)).toEqual(["Fix login"]);
      expect(result.nextCursor).toBe("cursor-2");
      expect(requests.at(-1)?.body).toEqual({
        filter: {
          and: [
            { property: "Stage", status: { does_not_equal: "Done" } },
            { property: "Tags", multi_select: { contains: "bug" } },
            { property: "Name", title: { contains: "login" } },
          ],
        },
        sorts: [{ timestamp: "last_edited_time", direction: "descending" }],
        page_size: 30,
        start_cursor: "cursor-1",
      });

      yield* api.listIssues({
        ...listInput,
        state: "closed",
        involvement: "assigned",
        viewer: THEO.id,
      });
      expect(requests.at(-1)?.body).toMatchObject({
        filter: {
          and: [
            { or: [{ property: "Stage", status: { equals: "Done" } }] },
            { property: "Owner", people: { contains: THEO.id } },
          ],
        },
      });
    }),
  );

  it.effect("reads an issue with its body, and says so when comments cannot be read", () =>
    Effect.gen(function* () {
      const { tracker } = fakeNotion({
        [`GET /v1/pages/${PAGE_KEY}`]: () => page(),
        [`GET /v1/data_sources/${SOURCE_ID}`]: () => SOURCE,
        [`GET /v1/blocks/${PAGE_KEY}/children`]: () =>
          list([
            { id: "b1", type: "paragraph", paragraph: { rich_text: [{ plain_text: "Hello" }] } },
            {
              id: "b2",
              type: "bulleted_list_item",
              has_children: true,
              bulleted_list_item: { rich_text: [{ plain_text: "outer" }] },
            },
          ]),
        "GET /v1/blocks/b2/children": () =>
          list([
            {
              id: "b3",
              type: "bulleted_list_item",
              bulleted_list_item: { rich_text: [{ plain_text: "inner" }] },
            },
          ]),
        "GET /v1/comments": () =>
          Response.json(
            {
              object: "error",
              status: 403,
              code: "restricted_resource",
              message: "Insufficient permissions.",
            },
            { status: 403 },
          ),
      });
      const api = yield* tracker;
      const detail = yield* api.getIssue({ ...target, key: PAGE_ID });
      expect(detail).toMatchObject({
        key: PAGE_KEY,
        body: "Hello\n\n- outer\n    - inner",
        states: [{ name: "Not started" }, { name: "Doing" }, { name: "Done" }],
        comments: [],
        commentsUnavailable: true,
        commentsCursor: null,
      });
    }),
  );

  it.effect("moves a row by the option's id, and refuses a row of another database", () =>
    Effect.gen(function* () {
      const other = "99999999-9999-9999-9999-999999999999";
      const { tracker, requests } = fakeNotion({
        [`GET /v1/pages/${PAGE_KEY}`]: () => page(),
        [`GET /v1/data_sources/${SOURCE_ID}`]: () => SOURCE,
        [`PATCH /v1/pages/${PAGE_KEY}`]: () => ({ object: "page", id: PAGE_ID }),
      });
      const api = yield* tracker;
      yield* api.setState({ ...target, key: PAGE_KEY, state: "Done" });
      expect(requests.at(-1)?.body).toEqual({
        properties: { Stage: { status: { id: "o-done" } } },
      });

      const unknown = yield* api
        .setState({ ...target, key: PAGE_KEY, state: "Shipped" })
        .pipe(Effect.flip);
      expect(unknown.detail).toContain("Not started, Doing, Done");

      const before = requests.length;
      const foreign = yield* api
        .comment({ ...target, scope: other, key: PAGE_KEY, body: "hi" })
        .pipe(Effect.flip);
      expect(foreign.reason).toBe("failed");
      expect(requests.slice(before).map((seen) => seen.method)).toEqual(["GET"]);
    }),
  );

  it.effect("files a row under the data source with its title property and body", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeNotion({
        [`GET /v1/data_sources/${SOURCE_ID}`]: () => SOURCE,
        "POST /v1/pages": () => page(),
        "POST /v1/comments": () => ({ object: "comment", id: "c1" }),
        [`GET /v1/pages/${PAGE_KEY}`]: () => page(),
      });
      const api = yield* tracker;
      const created = yield* api.create({
        ...target,
        title: "Fix login",
        body: "First.\n\nSecond.",
        labels: [],
        assignees: [],
      });
      expect(created).toEqual({
        key: PAGE_KEY,
        displayKey: "TASK-7",
        url: `https://www.notion.so/Fix-login-${PAGE_KEY}`,
      });
      expect(requests.at(-1)?.body).toMatchObject({
        parent: { type: "data_source_id", data_source_id: SOURCE_ID },
        properties: { Name: { title: [{ text: { content: "Fix login" } }] } },
        children: [
          { type: "paragraph", paragraph: { rich_text: [{ text: { content: "First." } }] } },
          { type: "paragraph", paragraph: { rich_text: [{ text: { content: "Second." } }] } },
        ],
      });

      yield* api.comment({ ...target, key: PAGE_KEY, body: "On it." });
      expect(requests.at(-1)?.body).toEqual({
        parent: { page_id: PAGE_KEY },
        rich_text: [{ type: "text", text: { content: "On it." } }],
      });
    }),
  );

  it.effect("names why Notion refused", () =>
    Effect.gen(function* () {
      const refuse = (status: number, headers: Record<string, string> = {}) =>
        fakeNotion({
          [`GET /v1/data_sources/${SOURCE_ID}`]: () =>
            Response.json(
              { object: "error", status, message: "API token is invalid." },
              { status, headers },
            ),
        }).tracker.pipe(
          Effect.flatMap((api) => api.listIssues(listInput)),
          Effect.flip,
        );
      expect((yield* refuse(401)).reason).toBe("unauthenticated");
      expect((yield* refuse(404)).reason).toBe("not-found");
      const limited = yield* refuse(429, { "retry-after": "7" });
      expect([limited.reason, limited.retryAt]).toEqual(["rate-limited", 7_000]);

      const disconnected = yield* fakeNotion({}, null).tracker.pipe(
        Effect.flatMap((api) => api.listIssues(listInput)),
        Effect.flip,
      );
      expect(disconnected.reason).toBe("unauthenticated");
    }),
  );
});
