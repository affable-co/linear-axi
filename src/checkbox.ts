import { AxiError } from "./errors.js";

/**
 * Task-list (checkbox) parsing and toggling for markdown bodies.
 *
 * Linear's API has no partial-update mutation, so `checkbox check|uncheck`
 * reads the full markdown, flips only the selected `[ ]`/`[x]` markers, and
 * writes the whole string back. Everything outside those single characters is
 * preserved byte-for-byte (including CRLF line endings).
 */

export interface CheckboxItem {
  /** 1-based position in document order. */
  index: number;
  checked: boolean;
  /** Nesting level: 0 for top-level items. */
  depth: number;
  /** Item text after the marker, trimmed. */
  text: string;
  /** Character offset of the marker character between the brackets. */
  markerOffset: number;
}

// Bullet (-, *, +) or ordered (1. / 1)) list item followed by a [ ]/[x] marker.
const TASK_RE = /^([ \t]*)((?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\](?=[ \t]|$)(.*)$/;
const LIST_ITEM_RE = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;

function indentWidth(indent: string): number {
  let width = 0;
  for (const ch of indent) width += ch === "\t" ? 4 - (width % 4) : 1;
  return width;
}

/** Split into lines with their start offsets; line text excludes `\n` and a trailing `\r`. */
function splitLines(body: string): { text: string; start: number }[] {
  const lines: { text: string; start: number }[] = [];
  let start = 0;
  while (start <= body.length) {
    const nl = body.indexOf("\n", start);
    const end = nl === -1 ? body.length : nl;
    let text = body.slice(start, end);
    if (text.endsWith("\r")) text = text.slice(0, -1);
    lines.push({ text, start });
    if (nl === -1) break;
    start = nl + 1;
  }
  return lines;
}

/**
 * Find every task-list item in a markdown body, in document order. Lines
 * inside fenced code blocks are skipped.
 */
export function parseCheckboxes(body: string | null | undefined): CheckboxItem[] {
  if (!body) return [];
  const items: CheckboxItem[] = [];
  let fence: { char: string; length: number } | undefined;
  // Indent widths of the enclosing list items, used to derive nesting depth.
  let indentStack: number[] = [];

  for (const line of splitLines(body)) {
    const fenceMatch = FENCE_RE.exec(line.text);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence.char &&
        fenceMatch[1].length >= fence.length &&
        line.text.slice(fenceMatch[0].length).trim() === ""
      ) {
        fence = undefined;
      }
      continue;
    }
    if (fenceMatch) {
      fence = { char: fenceMatch[1][0], length: fenceMatch[1].length };
      continue;
    }

    const listMatch = LIST_ITEM_RE.exec(line.text);
    if (!listMatch) {
      // A non-blank, unindented line that is not a list item ends the list.
      if (line.text.trim() !== "" && !/^[ \t]/.test(line.text)) indentStack = [];
      continue;
    }

    const width = indentWidth(listMatch[1]);
    while (indentStack.length > 0 && indentStack[indentStack.length - 1] >= width) indentStack.pop();
    const depth = indentStack.length;
    indentStack.push(width);

    const task = TASK_RE.exec(line.text);
    if (!task) continue;
    items.push({
      index: items.length + 1,
      checked: task[3] !== " ",
      depth,
      text: task[4].trim(),
      markerOffset: line.start + task[1].length + task[2].length + 1,
    });
  }
  return items;
}

/** Return the body with the given items' markers set to checked or unchecked. */
export function setCheckboxes(body: string, items: CheckboxItem[], checked: boolean): string {
  const marker = checked ? "x" : " ";
  let result = body;
  for (const item of items) {
    const current = result[item.markerOffset];
    if (current !== " " && current !== "x" && current !== "X") {
      throw new Error(`No checkbox marker at offset ${item.markerOffset}`);
    }
    if (item.checked === checked) continue;
    result = result.slice(0, item.markerOffset) + marker + result.slice(item.markerOffset + 1);
  }
  return result;
}

export interface CheckboxSelectors {
  indexes: string[];
  matches: string[];
}

const MAX_LISTED_TEXT = 60;

function describeItem(item: CheckboxItem): string {
  const text = item.text.length > MAX_LISTED_TEXT ? `${item.text.slice(0, MAX_LISTED_TEXT - 1)}…` : item.text;
  return `${item.index}. [${item.checked ? "x" : " "}] ${text}`;
}

/** Inline "Available: …" listing for resolver errors. */
export function describeCheckboxOptions(items: CheckboxItem[]): string {
  if (items.length === 0) return "Available: none (no checkboxes found)";
  return `Available: ${items.map(describeItem).join("; ")}`;
}

/**
 * Resolve --index / --match selectors to unique items in document order.
 * Every selector must hit exactly one item; otherwise a VALIDATION_ERROR is
 * thrown with the available items inlined.
 */
export function selectCheckboxes(
  items: CheckboxItem[],
  selectors: CheckboxSelectors,
  listCommand: string,
): CheckboxItem[] {
  const hint = [`Run \`${listCommand}\` to see checkbox indexes`];
  if (selectors.indexes.length === 0 && selectors.matches.length === 0) {
    throw new AxiError("Pass at least one --index <n> or --match <text>", "VALIDATION_ERROR", hint);
  }

  const selected = new Map<number, CheckboxItem>();

  for (const raw of selectors.indexes) {
    const n = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > items.length) {
      const range = items.length === 0 ? "there are no checkboxes" : `use 1-${items.length}`;
      throw new AxiError(
        `Invalid --index ${raw}: ${range}. ${describeCheckboxOptions(items)}`,
        "VALIDATION_ERROR",
        hint,
      );
    }
    selected.set(n, items[n - 1]);
  }

  for (const text of selectors.matches) {
    const needle = text.toLowerCase();
    const hits = items.filter((item) => item.text.toLowerCase().includes(needle));
    if (hits.length === 0) {
      throw new AxiError(
        `No checkbox matches: ${text}. ${describeCheckboxOptions(items)}`,
        "VALIDATION_ERROR",
        hint,
      );
    }
    if (hits.length > 1) {
      throw new AxiError(
        `Ambiguous --match ${text}: ${hits.length} checkboxes match (${hits.map(describeItem).join("; ")})`,
        "VALIDATION_ERROR",
        ["Use a longer --match or select by --index", ...hint],
      );
    }
    selected.set(hits[0].index, hits[0]);
  }

  return [...selected.values()].sort((a, b) => a.index - b.index);
}
