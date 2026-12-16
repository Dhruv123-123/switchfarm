/**
 * Notion page content as Markdown, and plain text as the rich text Notion takes back. Pure: the
 * shapes here are the few fields of Notion's block and rich text objects this reads.
 */

export interface NotionRichText {
  readonly plain_text: string;
  readonly href?: string | null | undefined;
  readonly annotations?:
    | {
        readonly bold?: boolean | undefined;
        readonly italic?: boolean | undefined;
        readonly strikethrough?: boolean | undefined;
        readonly code?: boolean | undefined;
      }
    | null
    | undefined;
}

interface NotionBlockText {
  readonly rich_text?: ReadonlyArray<NotionRichText> | undefined;
  readonly checked?: boolean | null | undefined;
  readonly language?: string | null | undefined;
}

/** A block with the children read for it; Notion serves one level per request. */
export interface NotionBlock {
  readonly type: string;
  readonly children?: ReadonlyArray<NotionBlock> | undefined;
  readonly paragraph?: NotionBlockText | undefined;
  readonly heading_1?: NotionBlockText | undefined;
  readonly heading_2?: NotionBlockText | undefined;
  readonly heading_3?: NotionBlockText | undefined;
  readonly heading_4?: NotionBlockText | undefined;
  readonly bulleted_list_item?: NotionBlockText | undefined;
  readonly numbered_list_item?: NotionBlockText | undefined;
  readonly to_do?: NotionBlockText | undefined;
  readonly code?: NotionBlockText | undefined;
  readonly quote?: NotionBlockText | undefined;
  readonly callout?: NotionBlockText | undefined;
}

/** Notion's cap on one text object's content. */
const TEXT_LIMIT = 2_000;
/** Notion's cap on the children one request creates. */
const CHILDREN_LIMIT = 100;
const NESTED_INDENT = "    ";

export const plainText = (text: ReadonlyArray<NotionRichText> | null | undefined) =>
  (text ?? []).map((part) => part.plain_text).join("");

/** Emphasis markers must hug the words, so the whitespace around them stays outside. */
function wrap(text: string, marker: string): string {
  const [, lead = "", core = "", trail = ""] = /^(\s*)([\s\S]*?)(\s*)$/u.exec(text) ?? [];
  return core.length === 0 ? text : `${lead}${marker}${core}${marker}${trail}`;
}

export function richTextToMarkdown(text: ReadonlyArray<NotionRichText> | null | undefined): string {
  return (text ?? [])
    .map((part) => {
      const marks = part.annotations ?? {};
      let out = part.plain_text;
      if (marks.code === true) out = wrap(out, "`");
      if (marks.bold === true) out = wrap(out, "**");
      if (marks.italic === true) out = wrap(out, "_");
      if (marks.strikethrough === true) out = wrap(out, "~~");
      return part.href == null || out.trim().length === 0 ? out : `[${out}](${part.href})`;
    })
    .join("");
}

const LIST_TYPES = new Set(["bulleted_list_item", "numbered_list_item", "to_do"]);

const indent = (text: string, prefix: string) =>
  text
    .split("\n")
    .map((line) => (line.length === 0 ? line : `${prefix}${line}`))
    .join("\n");

function renderBlock(block: NotionBlock, ordinal: number): string {
  switch (block.type) {
    case "paragraph":
      return richTextToMarkdown(block.paragraph?.rich_text);
    case "heading_1":
      return `# ${richTextToMarkdown(block.heading_1?.rich_text)}`;
    case "heading_2":
      return `## ${richTextToMarkdown(block.heading_2?.rich_text)}`;
    case "heading_3":
      return `### ${richTextToMarkdown(block.heading_3?.rich_text)}`;
    case "heading_4":
      return `#### ${richTextToMarkdown(block.heading_4?.rich_text)}`;
    case "bulleted_list_item":
      return `- ${richTextToMarkdown(block.bulleted_list_item?.rich_text)}`;
    case "numbered_list_item":
      return `${ordinal}. ${richTextToMarkdown(block.numbered_list_item?.rich_text)}`;
    case "to_do":
      return `- [${block.to_do?.checked === true ? "x" : " "}] ${richTextToMarkdown(block.to_do?.rich_text)}`;
    case "code": {
      const code = plainText(block.code?.rich_text);
      const fence = code.includes("```") ? "````" : "```";
      const language = block.code?.language ?? "";
      return `${fence}${language === "plain text" ? "" : language}\n${code}\n${fence}`;
    }
    case "quote":
      return indent(richTextToMarkdown(block.quote?.rich_text), "> ") || ">";
    case "callout":
      return indent(richTextToMarkdown(block.callout?.rich_text), "> ") || ">";
    case "divider":
      return "---";
    default:
      return `_[Notion ${block.type.replaceAll("_", " ")} block]_`;
  }
}

/** Top-level blocks in order; list items stay one list, and their children nest under them. */
export function blocksToMarkdown(blocks: ReadonlyArray<NotionBlock>): string {
  let out = "";
  let ordinal = 0;
  let previous: string | null = null;
  for (const block of blocks) {
    ordinal = block.type === "numbered_list_item" ? ordinal + 1 : 0;
    const isListItem = LIST_TYPES.has(block.type);
    const nested = blocksToMarkdown(block.children ?? []);
    const rendered =
      nested.length === 0
        ? renderBlock(block, ordinal)
        : isListItem
          ? `${renderBlock(block, ordinal)}\n${indent(nested, NESTED_INDENT)}`
          : `${renderBlock(block, ordinal)}\n\n${nested}`;
    if (previous !== null) out += isListItem && LIST_TYPES.has(previous) ? "\n" : "\n\n";
    out += rendered;
    previous = block.type;
  }
  return out.trim();
}

/** Plain text as rich text, split at Notion's per-object cap. */
export function toRichText(text: string) {
  const parts: Array<{ type: "text"; text: { content: string } }> = [];
  for (let start = 0; start < text.length; start += TEXT_LIMIT) {
    parts.push({ type: "text", text: { content: text.slice(start, start + TEXT_LIMIT) } });
  }
  return parts;
}

/**
 * A body as paragraph blocks, one per blank-line-separated passage. The text is kept as written:
 * Markdown syntax is not turned into Notion formatting.
 */
export function textToParagraphBlocks(body: string) {
  const passages = body
    .split(/\n{2,}/u)
    .map((passage) => passage.trim())
    .filter((passage) => passage.length > 0);
  // Past the cap the rest shares the last block rather than being dropped.
  const kept =
    passages.length <= CHILDREN_LIMIT
      ? passages
      : [...passages.slice(0, CHILDREN_LIMIT - 1), passages.slice(CHILDREN_LIMIT - 1).join("\n\n")];
  return kept.map((passage) => ({
    object: "block" as const,
    type: "paragraph" as const,
    paragraph: { rich_text: toRichText(passage) },
  }));
}
