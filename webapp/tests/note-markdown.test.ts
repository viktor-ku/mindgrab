import { expect, test } from "bun:test";
import type { JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { noteExtensions, noteLinkHref, noteMarkdown } from "../src/note-editor";
import { LINKED_NOTES, UNLINKED_NOTES } from "./hostile-notes";

const markdown = new MarkdownManager({
  extensions: noteExtensions(),
  ...noteMarkdown(),
});
const nodes = (node: JSONContent): JSONContent[] => [
  node,
  ...(node.content ?? []).flatMap(nodes),
];
const links = (note: string) =>
  nodes(markdown.parse(note)).flatMap((node) =>
    (node.marks ?? [])
      .filter((mark) => mark.type === "link")
      .map((mark) => ({
        text: node.text,
        href: mark.attrs?.href,
        title: mark.attrs?.title ?? null,
      })),
  );

test("a note links only to whole http, https and mailto addresses", () => {
  for (const note of UNLINKED_NOTES)
    expect([note, links(note)]).toEqual([note, []]);
  for (const [note, href] of LINKED_NOTES) {
    const found = links(note).map((link) => noteLinkHref(link.href));
    expect([note, found]).toEqual([note, [href]]);
  }

  // The same rule decides what a link draws with and what Ctrl+click opens.
  for (const href of [
    "javascript:alert(1)",
    " \tJaVa\nScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "blob:https://mindgrab.app/1",
    "ftp://example.com/a",
    "tel:+3725550100",
    "//evil.example/a",
    "/api/logout.php",
    "evil.example/a",
    "",
    undefined,
    null,
    { href: "https://example.com" },
  ])
    expect([href, noteLinkHref(href)]).toEqual([href, undefined]);
  expect(noteLinkHref("https://example.com/a b")).toBe(
    "https://example.com/a%20b",
  );
  expect(noteLinkHref("https:/api/logout.php")).toBe("https://api/logout.php");
});
