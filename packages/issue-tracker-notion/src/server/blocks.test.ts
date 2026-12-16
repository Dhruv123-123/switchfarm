import { describe, expect, it } from "@effect/vitest";

import { blocksToMarkdown, textToParagraphBlocks, type NotionBlock } from "./blocks.ts";

const text = (plain_text: string, extra: object = {}) => [{ plain_text, ...extra }];

describe("blocksToMarkdown", () => {
  it("renders the blocks an issue body is written in", () => {
    const blocks: NotionBlock[] = [
      { type: "heading_2", heading_2: { rich_text: text("Steps") } },
      {
        type: "paragraph",
        paragraph: {
          rich_text: [
            { plain_text: "Open " },
            { plain_text: "Settings ", annotations: { bold: true } },
            { plain_text: "docs", href: "https://example.test/docs" },
            { plain_text: " then run " },
            { plain_text: "vp check", annotations: { code: true } },
          ],
        },
      },
      {
        type: "bulleted_list_item",
        bulleted_list_item: { rich_text: text("one") },
        children: [{ type: "to_do", to_do: { rich_text: text("nested"), checked: true } }],
      },
      { type: "bulleted_list_item", bulleted_list_item: { rich_text: text("two") } },
      { type: "numbered_list_item", numbered_list_item: { rich_text: text("first") } },
      { type: "numbered_list_item", numbered_list_item: { rich_text: text("second") } },
      { type: "to_do", to_do: { rich_text: text("todo"), checked: false } },
      { type: "code", code: { rich_text: text("const a = 1;"), language: "typescript" } },
      { type: "quote", quote: { rich_text: text("said\ntwice") } },
      { type: "divider" },
      { type: "child_database" },
    ];
    expect(blocksToMarkdown(blocks)).toBe(
      [
        "## Steps",
        "",
        "Open **Settings** [docs](https://example.test/docs) then run `vp check`",
        "",
        "- one",
        "    - [x] nested",
        "- two",
        "1. first",
        "2. second",
        "- [ ] todo",
        "",
        "```typescript\nconst a = 1;\n```",
        "",
        "> said\n> twice",
        "",
        "---",
        "",
        "_[Notion child database block]_",
      ].join("\n"),
    );
  });
});

describe("textToParagraphBlocks", () => {
  it("splits a passage at Notion's 2000 character cap instead of being refused", () => {
    const blocks = textToParagraphBlocks(`intro\n\n${"x".repeat(4_500)}`);
    expect(
      blocks.map((block) => block.paragraph.rich_text.map((part) => part.text.content.length)),
    ).toEqual([[5], [2_000, 2_000, 500]]);
  });
});
