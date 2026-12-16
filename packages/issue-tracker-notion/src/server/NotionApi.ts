/**
 * Notion's REST API at one pinned version, signed with the internal integration secret saved in
 * Settings. Since 2025-09-03 a database holds data sources, and rows are queried and created
 * through a data source id. Notion writes its refusals for people, so they pass through.
 */
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { IssueTrackerKind } from "@t3tools/contracts";
import {
  IssueTrackerError,
  type IssueTrackerCredential,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import type { NotionBlock } from "./blocks.ts";

export const KIND = IssueTrackerKind.make("notion");
const ORIGIN = "https://api.notion.com";
/** `archived` is `in_trash` and rows live in data sources from this version on. */
const NOTION_VERSION = "2026-03-11";
const REQUEST_TIMEOUT = "30 seconds";
const PAGE = 100;
/** Pages read of a list that is wanted whole; past it the list is reported truncated. */
const MAX_PAGES = 5;
/** Blocks whose children are read, one request each, so a long page stays a handful of calls. */
const MAX_NESTED_READS = 20;

const RichText = Schema.Struct({
  plain_text: Schema.String,
  href: Schema.optional(Schema.NullOr(Schema.String)),
  annotations: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        bold: Schema.optional(Schema.Boolean),
        italic: Schema.optional(Schema.Boolean),
        strikethrough: Schema.optional(Schema.Boolean),
        code: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
});

/** Often only an id: a name needs the integration's user information capability. */
const User = Schema.Struct({
  id: Schema.String,
  type: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.optional(Schema.NullOr(Schema.String)),
  avatar_url: Schema.optional(Schema.NullOr(Schema.String)),
});
export type NotionUser = typeof User.Type;

const BotUser = Schema.Struct({
  ...User.fields,
  bot: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        owner: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              type: Schema.optional(Schema.String),
              user: Schema.optional(Schema.NullOr(User)),
            }),
          ),
        ),
        workspace_name: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});
export type NotionBotUser = typeof BotUser.Type;

const Option_ = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: Schema.optional(Schema.NullOr(Schema.String)),
});
export type NotionOption = typeof Option_.Type;

const Options = Schema.Struct({ options: Schema.optional(Schema.Array(Option_)) });

const SchemaProperty = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  status: Schema.optional(
    Schema.Struct({
      ...Options.fields,
      groups: Schema.optional(
        Schema.Array(
          Schema.Struct({ name: Schema.String, option_ids: Schema.Array(Schema.String) }),
        ),
      ),
    }),
  ),
  select: Schema.optional(Options),
});
export type NotionSchemaProperty = typeof SchemaProperty.Type;

const DataSourceName = Schema.Struct({
  id: Schema.String,
  title: Schema.optional(Schema.NullOr(Schema.Array(RichText))),
});

const DataSource = Schema.Struct({
  ...DataSourceName.fields,
  properties: Schema.Record(Schema.String, SchemaProperty),
});
export type NotionDataSource = typeof DataSource.Type;

const PropertyValue = Schema.Struct({
  type: Schema.String,
  title: Schema.optional(Schema.Array(RichText)),
  status: Schema.optional(Schema.NullOr(Option_)),
  select: Schema.optional(Schema.NullOr(Option_)),
  multi_select: Schema.optional(Schema.Array(Option_)),
  people: Schema.optional(Schema.Array(User)),
  unique_id: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        prefix: Schema.optional(Schema.NullOr(Schema.String)),
        number: Schema.optional(Schema.NullOr(Schema.Number)),
      }),
    ),
  ),
});
export type NotionPropertyValue = typeof PropertyValue.Type;

const Page = Schema.Struct({
  id: Schema.String,
  created_time: Schema.String,
  last_edited_time: Schema.String,
  created_by: Schema.optional(Schema.NullOr(User)),
  parent: Schema.optional(
    Schema.NullOr(Schema.Struct({ data_source_id: Schema.optional(Schema.String) })),
  ),
  properties: Schema.Record(Schema.String, PropertyValue),
  url: Schema.String,
});
export type NotionPage = typeof Page.Type;

/** A write may answer with the page's id alone. */
const WrittenPage = Schema.Struct({
  id: Schema.String,
  url: Schema.optional(Schema.NullOr(Schema.String)),
  properties: Schema.optional(Schema.Record(Schema.String, PropertyValue)),
});
export type NotionWrittenPage = typeof WrittenPage.Type;

const Comment = Schema.Struct({
  id: Schema.String,
  created_time: Schema.String,
  created_by: Schema.optional(Schema.NullOr(User)),
  rich_text: Schema.optional(Schema.Array(RichText)),
  display_name: Schema.optional(
    Schema.NullOr(Schema.Struct({ resolved_name: Schema.optional(Schema.NullOr(Schema.String)) })),
  ),
});
export type NotionComment = typeof Comment.Type;

const BlockText = Schema.Struct({
  rich_text: Schema.optional(Schema.Array(RichText)),
  checked: Schema.optional(Schema.NullOr(Schema.Boolean)),
  language: Schema.optional(Schema.NullOr(Schema.String)),
});

const Block = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  has_children: Schema.optional(Schema.Boolean),
  paragraph: Schema.optional(BlockText),
  heading_1: Schema.optional(BlockText),
  heading_2: Schema.optional(BlockText),
  heading_3: Schema.optional(BlockText),
  heading_4: Schema.optional(BlockText),
  bulleted_list_item: Schema.optional(BlockText),
  numbered_list_item: Schema.optional(BlockText),
  to_do: Schema.optional(BlockText),
  code: Schema.optional(BlockText),
  quote: Schema.optional(BlockText),
  callout: Schema.optional(BlockText),
});

const listOf = <S extends Schema.Top>(item: S) =>
  Schema.Struct({
    results: Schema.Array(item),
    has_more: Schema.optional(Schema.NullOr(Schema.Boolean)),
    next_cursor: Schema.optional(Schema.NullOr(Schema.String)),
  });

const ErrorBody = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.optional(Schema.NullOr(Schema.String)),
    message: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);

export const fail = (
  operation: string,
  reason: IssueTrackerError["reason"],
  detail: string,
  extra: { readonly retryAt?: number | undefined; readonly cause?: unknown } = {},
) =>
  new IssueTrackerError({
    tracker: KIND,
    operation,
    reason,
    detail,
    ...(extra.retryAt === undefined ? {} : { retryAt: extra.retryAt }),
    ...(extra.cause === undefined ? {} : { cause: extra.cause }),
  });

function retryAt(value: string | undefined, now: number): number | undefined {
  const seconds = /^\d+$/u.test(value?.trim() ?? "") ? Number(value) : Number.NaN;
  return Number.isSafeInteger(seconds) ? now + seconds * 1_000 : undefined;
}

type Query = Readonly<Record<string, string | number | undefined>>;

export class NotionApi extends Context.Service<
  NotionApi,
  {
    /** The integration's own bot user. Takes the credential so a new one is vetted before it is stored. */
    readonly me: (
      credential?: IssueTrackerCredential,
    ) => Effect.Effect<NotionBotUser, IssueTrackerError>;
    /** Every data source shared with the integration. */
    readonly dataSources: (
      credential?: IssueTrackerCredential,
    ) => Effect.Effect<ReadonlyArray<Pick<NotionDataSource, "id" | "title">>, IssueTrackerError>;
    /** A data source with its property schema. */
    readonly dataSource: (id: string) => Effect.Effect<NotionDataSource, IssueTrackerError>;
    readonly query: (input: {
      readonly dataSourceId: string;
      readonly filter: unknown;
      readonly sort: "created_time" | "last_edited_time";
      readonly limit: number;
      readonly cursor?: string | undefined;
    }) => Effect.Effect<
      { readonly pages: ReadonlyArray<NotionPage>; readonly nextCursor: string | null },
      IssueTrackerError
    >;
    readonly page: (id: string) => Effect.Effect<NotionPage, IssueTrackerError>;
    /** The page's content, with one level of children under the first blocks that have any. */
    readonly blocks: (
      pageId: string,
    ) => Effect.Effect<
      { readonly blocks: ReadonlyArray<NotionBlock>; readonly truncated: boolean },
      IssueTrackerError
    >;
    /** Open discussions only, which is all Notion serves. Needs the read comments capability. */
    readonly comments: (input: {
      readonly pageId: string;
      readonly cursor?: string | undefined;
    }) => Effect.Effect<
      { readonly comments: ReadonlyArray<NotionComment>; readonly nextCursor: string | null },
      IssueTrackerError
    >;
    readonly createPage: (input: {
      readonly dataSourceId: string;
      readonly properties: Record<string, unknown>;
      readonly children: ReadonlyArray<unknown>;
    }) => Effect.Effect<NotionWrittenPage, IssueTrackerError>;
    readonly updatePage: (
      id: string,
      properties: Record<string, unknown>,
    ) => Effect.Effect<void, IssueTrackerError>;
    readonly addComment: (
      pageId: string,
      richText: ReadonlyArray<unknown>,
    ) => Effect.Effect<void, IssueTrackerError>;
  }
>()("@t3tools/issue-tracker-notion/server/NotionApi") {}

export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const host = yield* IssueTrackerHost.IssueTrackerHost;

  const storedToken = (operation: string) =>
    host.credentials.get(KIND).pipe(
      Effect.flatMap(
        Effect.fromOption(() =>
          fail(operation, "unauthenticated", "Notion is not connected on this server."),
        ),
      ),
      Effect.map((credential) => credential.token),
    );

  const refusal = Effect.fn("NotionApi.refusal")(function* (
    operation: string,
    response: HttpClientResponse.HttpClientResponse,
  ): Effect.fn.Return<never, IssueTrackerError> {
    const now = yield* Clock.currentTimeMillis;
    const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    const said = Option.match(decodeErrorBody(body), {
      onNone: () => undefined,
      onSome: (error) => error.message?.trim() || undefined,
    });
    if (response.status === 429) {
      return yield* fail(operation, "rate-limited", "Notion's rate limit was reached.", {
        retryAt: retryAt(response.headers["retry-after"], now),
      });
    }
    if (response.status === 401) {
      return yield* fail(operation, "unauthenticated", "Notion rejected the integration secret.");
    }
    if (response.status === 404) {
      // Notion answers 404 for anything the integration was not given access to.
      return yield* fail(
        operation,
        "not-found",
        "Notion has nothing by that id, or it is not shared with this integration.",
      );
    }
    return yield* fail(
      operation,
      "failed",
      said ??
        (response.status === 403
          ? "This Notion integration is not allowed to do that. Check its capabilities."
          : `Notion returned HTTP ${response.status}.`),
    );
  });

  const send = Effect.fn("NotionApi.send")(function* <S extends Schema.Top>(
    operation: string,
    schema: S,
    request: {
      readonly method: "GET" | "POST" | "PATCH";
      readonly path: string;
      readonly query?: Query;
      readonly body?: unknown;
      readonly credential?: IssueTrackerCredential | undefined;
    },
  ): Effect.fn.Return<S["Type"], IssueTrackerError, S["DecodingServices"]> {
    yield* Effect.annotateCurrentSpan({ "notion.operation": operation });
    const token = (request.credential?.token ?? (yield* storedToken(operation))).trim();
    if (token.length === 0) {
      return yield* fail(operation, "unauthenticated", "Enter the integration's secret.");
    }
    const base = HttpClientRequest.make(request.method)(`${ORIGIN}${request.path}`, {
      urlParams: Object.entries(request.query ?? {}).flatMap(([key, value]) =>
        value === undefined ? [] : [[key, String(value)] as const],
      ),
    }).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeader("Notion-Version", NOTION_VERSION),
    );
    const unreachable = (cause: unknown) =>
      fail(operation, "failed", "Notion could not be reached.", { cause });
    // The deadline covers the body too: a server can send its headers and then stall.
    return yield* Effect.gen(function* () {
      const response = yield* httpClient
        .execute(
          request.body === undefined
            ? base
            : base.pipe(HttpClientRequest.bodyJsonUnsafe(request.body)),
        )
        .pipe(Effect.mapError(unreachable));
      if (response.status < 200 || response.status >= 300) {
        return yield* refusal(operation, response);
      }
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError((cause) =>
          fail(operation, "failed", "Notion returned an unexpected body.", { cause }),
        ),
      );
    }).pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((error) => (Cause.isTimeoutError(error) ? unreachable(error) : error)),
    );
  });

  /** Follows `next_cursor` until Notion has no more or the cap is reached. */
  const paged = Effect.fn("NotionApi.paged")(function* <A>(
    read: (cursor: string | undefined) => Effect.Effect<
      {
        readonly results: ReadonlyArray<A>;
        readonly has_more?: boolean | null | undefined;
        readonly next_cursor?: string | null | undefined;
      },
      IssueTrackerError
    >,
    maxPages = MAX_PAGES,
  ): Effect.fn.Return<
    { readonly items: ReadonlyArray<A>; readonly nextCursor: string | null },
    IssueTrackerError
  > {
    const items: A[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page += 1) {
      const batch = yield* read(cursor);
      items.push(...batch.results);
      if (batch.has_more !== true || batch.next_cursor == null) return { items, nextCursor: null };
      cursor = batch.next_cursor;
    }
    return { items, nextCursor: cursor ?? null };
  });

  const me: NotionApi["Service"]["me"] = (credential) =>
    send("me", BotUser, { method: "GET", path: "/v1/users/me", credential });

  const dataSources: NotionApi["Service"]["dataSources"] = (credential) =>
    paged((cursor) =>
      send("dataSources", listOf(DataSourceName), {
        method: "POST",
        path: "/v1/search",
        body: {
          filter: { property: "object", value: "data_source" },
          page_size: PAGE,
          ...(cursor === undefined ? {} : { start_cursor: cursor }),
        },
        credential,
      }),
    ).pipe(Effect.map((page) => page.items));

  const dataSource: NotionApi["Service"]["dataSource"] = (id) =>
    send("dataSource", DataSource, {
      method: "GET",
      path: `/v1/data_sources/${encodeURIComponent(id)}`,
    });

  const query: NotionApi["Service"]["query"] = (input) =>
    send("query", listOf(Page), {
      method: "POST",
      path: `/v1/data_sources/${encodeURIComponent(input.dataSourceId)}/query`,
      body: {
        ...(input.filter === undefined ? {} : { filter: input.filter }),
        sorts: [{ timestamp: input.sort, direction: "descending" }],
        page_size: Math.max(1, Math.min(input.limit, PAGE)),
        ...(input.cursor === undefined ? {} : { start_cursor: input.cursor }),
      },
    }).pipe(
      Effect.map((page) => ({
        pages: page.results,
        nextCursor: page.has_more === true ? (page.next_cursor ?? null) : null,
      })),
    );

  const page: NotionApi["Service"]["page"] = (id) =>
    send("page", Page, { method: "GET", path: `/v1/pages/${encodeURIComponent(id)}` });

  const children = (blockId: string, maxPages: number) =>
    paged(
      (cursor) =>
        send("blocks", listOf(Block), {
          method: "GET",
          path: `/v1/blocks/${encodeURIComponent(blockId)}/children`,
          query: { page_size: PAGE, start_cursor: cursor },
        }),
      maxPages,
    );

  const blocks: NotionApi["Service"]["blocks"] = Effect.fn("NotionApi.blocks")(function* (pageId) {
    const top = yield* children(pageId, MAX_PAGES);
    const parents = top.items.filter((block) => block.has_children === true);
    const nested = yield* Effect.forEach(
      parents.slice(0, MAX_NESTED_READS),
      (block) => children(block.id, 1).pipe(Effect.map((read) => [block.id, read] as const)),
      { concurrency: 3 },
    );
    const byParent = new Map(nested);
    return {
      blocks: top.items.map((block) => ({ ...block, children: byParent.get(block.id)?.items })),
      truncated:
        top.nextCursor !== null ||
        parents.length > MAX_NESTED_READS ||
        nested.some(([, read]) => read.nextCursor !== null),
    };
  });

  const comments: NotionApi["Service"]["comments"] = (input) =>
    send("comments", listOf(Comment), {
      method: "GET",
      path: "/v1/comments",
      query: { block_id: input.pageId, page_size: PAGE, start_cursor: input.cursor },
    }).pipe(
      Effect.map((read) => ({
        comments: read.results,
        nextCursor: read.has_more === true ? (read.next_cursor ?? null) : null,
      })),
    );

  const createPage: NotionApi["Service"]["createPage"] = (input) =>
    send("createPage", WrittenPage, {
      method: "POST",
      path: "/v1/pages",
      body: {
        parent: { type: "data_source_id", data_source_id: input.dataSourceId },
        properties: input.properties,
        ...(input.children.length === 0 ? {} : { children: input.children }),
      },
    });

  const updatePage: NotionApi["Service"]["updatePage"] = (id, properties) =>
    send("updatePage", Schema.Unknown, {
      method: "PATCH",
      path: `/v1/pages/${encodeURIComponent(id)}`,
      body: { properties },
    }).pipe(Effect.asVoid);

  const addComment: NotionApi["Service"]["addComment"] = (pageId, richText) =>
    send("addComment", Schema.Unknown, {
      method: "POST",
      path: "/v1/comments",
      body: { parent: { page_id: pageId }, rich_text: richText },
    }).pipe(Effect.asVoid);

  return NotionApi.of({
    me,
    dataSources,
    dataSource,
    query,
    page,
    blocks,
    comments,
    createPage,
    updatePage,
    addComment,
  });
});

export const layer = Layer.effect(NotionApi, make);
