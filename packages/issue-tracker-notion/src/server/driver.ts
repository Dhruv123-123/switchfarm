import * as Effect from "effect/Effect";

import * as NotionApi from "./NotionApi.ts";
import * as NotionIssueTracker from "./NotionIssueTracker.ts";

/**
 * Notion databases as a tracker over Notion's REST API. Needs the platform HttpClient, and the
 * server's `IssueTrackerHost` for the internal integration secret saved in Settings.
 */
export const make = NotionIssueTracker.make.pipe(
  Effect.provideServiceEffect(NotionApi.NotionApi, NotionApi.make),
);
