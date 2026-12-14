import type { LinearContext } from "../context.js";
import { getAllFlags, getPositional, rejectUnknownFlags } from "../args.js";
import { parseCheckboxes, selectCheckboxes, setCheckboxes, type CheckboxItem } from "../checkbox.js";
import { AxiError } from "../errors.js";
import { formatCountLine } from "../format.js";
import { gqlQuery } from "../linear.js";
import { isUuid, normalizeIssueRef } from "../resolve.js";
import { getSuggestions, shellArg } from "../suggestions.js";
import {
  boolYesNo,
  field,
  renderDetail,
  renderError,
  renderHelp,
  renderList,
  renderOutput,
  type FieldDef,
} from "../toon.js";

export const CHECKBOX_HELP = `usage: linear-axi checkbox <subcommand> <issue-or-comment> [flags]
subcommands[3]:
  list, check, uncheck
list: prints every checkbox with its 1-based index, checked state, nesting depth, and text
check flags{2}: --index <n> (1-based, repeatable), --match <text> (case-insensitive substring, repeatable)
uncheck flags{2}: --index <n> (1-based, repeatable), --match <text> (case-insensitive substring, repeatable)
notes:
  An issue identifier (ABC-123, or a bare number with --team) targets the issue description.
  A UUID targets a comment (ids from \`issue comments\`) or an issue with that id.
  --index and --match can be repeated and mixed; all selected items change in one write.
  Each --match must hit exactly one item; zero or several matches fail and nothing is written.
  Items already in the requested state are left alone; if nothing changes the result is \`message: Already checked\`.
  Checkbox-looking lines inside fenced code blocks are ignored. Only your own comments can be edited.
examples:
  linear-axi checkbox list ABC-123
  linear-axi checkbox check ABC-123 --index 1 --index 3
  linear-axi checkbox uncheck ABC-123 --match "write tests"
  linear-axi checkbox check 5f2c9c1e-1a2b-4c3d-9e8f-0a1b2c3d4e5f --match "docs updated"
`;

interface CheckboxTarget {
  kind: "issue" | "comment";
  /** UUID used for the update mutation. */
  id: string;
  /** Reference shown in output and suggestions: issue identifier or comment UUID. */
  ref: string;
  /** Parent issue identifier for comments. */
  issue: string | null;
  body: string;
  /** Comments only: author display name and whether the caller wrote it. */
  author?: { name: string; isMe: boolean } | null;
}

interface IssueNode {
  id: string;
  identifier: string;
  description: string | null;
}

interface CommentNode {
  id: string;
  body: string | null;
  user: { displayName: string; isMe: boolean } | null;
  issue: { identifier: string } | null;
}

async function fetchIssueTarget(ref: string): Promise<CheckboxTarget | null> {
  let data: { issue: IssueNode | null };
  try {
    data = await gqlQuery<{ issue: IssueNode | null }>(
      `query($id: String!) { issue(id: $id) { id identifier description } }`,
      { id: ref },
    );
  } catch (error) {
    if (error instanceof AxiError && error.code === "NOT_FOUND") return null;
    throw error;
  }
  if (!data.issue) return null;
  return {
    kind: "issue",
    id: data.issue.id,
    ref: data.issue.identifier,
    issue: data.issue.identifier,
    body: data.issue.description ?? "",
  };
}

async function fetchCommentTarget(id: string): Promise<CheckboxTarget | null> {
  let data: { comment: CommentNode | null };
  try {
    data = await gqlQuery<{ comment: CommentNode | null }>(
      `query($id: String!) { comment(id: $id) {
        id body
        user { displayName isMe }
        issue { identifier }
      } }`,
      { id },
    );
  } catch (error) {
    if (error instanceof AxiError && error.code === "NOT_FOUND") return null;
    throw error;
  }
  if (!data.comment) return null;
  const c = data.comment;
  return {
    kind: "comment",
    id: c.id,
    ref: c.id,
    issue: c.issue?.identifier ?? null,
    body: c.body ?? "",
    author: c.user ? { name: c.user.displayName, isMe: c.user.isMe } : null,
  };
}

/**
 * Issue identifiers target the description. UUIDs are tried as a comment
 * first (the common case: ids come from `issue comments`), then as an issue.
 */
async function resolveTarget(raw: string, ctx?: LinearContext): Promise<CheckboxTarget> {
  const trimmed = raw.trim();
  if (isUuid(trimmed)) {
    const target = (await fetchCommentTarget(trimmed)) ?? (await fetchIssueTarget(trimmed));
    if (target) return target;
    throw new AxiError(`No issue or comment found with id ${trimmed}`, "NOT_FOUND", [
      "Run `linear-axi issue comments <issue>` to see comment ids",
    ]);
  }
  const ref = normalizeIssueRef(trimmed, ctx);
  const target = await fetchIssueTarget(ref);
  if (!target) {
    throw new AxiError(`Issue ${ref} not found`, "NOT_FOUND", [
      "Run `linear-axi issue list` to see recent issues",
    ]);
  }
  return target;
}

function describeTarget(target: CheckboxTarget): string {
  return target.kind === "issue" ? `${target.ref} description` : `comment ${target.ref}`;
}

function targetBlock(target: CheckboxTarget, extra: Record<string, unknown> = {}): string {
  const item: Record<string, unknown> = { id: target.ref, type: target.kind, ...extra };
  const schema: FieldDef[] = [field("id"), field("type")];
  if (target.kind === "comment") {
    item["issue"] = target.issue ?? "none";
    schema.push(field("issue"));
  }
  for (const key of Object.keys(extra)) schema.push(field(key));
  return renderDetail("target", item, schema);
}

const listSchema: FieldDef[] = [field("index"), boolYesNo("checked"), field("depth"), field("text")];

function requireTargetRef(args: string[], valueTakingFlags: readonly string[] = []): string {
  const ref = getPositional(args, 1, valueTakingFlags);
  if (!ref) {
    throw new AxiError("Missing issue or comment id", "VALIDATION_ERROR", [
      "Pass an issue identifier like ABC-123 or a comment id from `linear-axi issue comments <issue>`",
    ]);
  }
  return ref;
}

// ---------------------------------------------------------------------------
// list

async function listCheckboxes(args: string[], ctx?: LinearContext): Promise<string> {
  rejectUnknownFlags(args.slice(1), "checkbox list", []);
  const target = await resolveTarget(requireTargetRef(args), ctx);
  const items = parseCheckboxes(target.body);

  const blocks: string[] = [targetBlock(target)];
  if (items.length === 0) {
    blocks.push(`checkboxes: 0 found in ${describeTarget(target)}`);
  } else {
    blocks.push(formatCountLine({ count: items.length }));
    blocks.push(renderList("checkboxes", items, listSchema));
  }
  blocks.push(
    renderHelp(getSuggestions({ domain: "checkbox", action: "list", id: target.ref, isEmpty: items.length === 0, ctx })),
  );
  return renderOutput(blocks);
}

// ---------------------------------------------------------------------------
// check / uncheck

const SET_FLAGS = ["--index", "--match"];

async function setCheckboxState(args: string[], checked: boolean, ctx?: LinearContext): Promise<string> {
  const action = checked ? "check" : "uncheck";
  rejectUnknownFlags(args.slice(1), `checkbox ${action}`, SET_FLAGS);
  const rawRef = requireTargetRef(args, SET_FLAGS);
  const selectors = { indexes: getAllFlags(args, "--index"), matches: getAllFlags(args, "--match") };
  if (selectors.indexes.length === 0 && selectors.matches.length === 0) {
    throw new AxiError("Pass at least one --index <n> or --match <text>", "VALIDATION_ERROR", [
      `Run \`linear-axi checkbox list ${shellArg(rawRef)}\` to see checkbox indexes`,
    ]);
  }

  const target = await resolveTarget(rawRef, ctx);
  const items = parseCheckboxes(target.body);
  const selected = selectCheckboxes(items, selectors, `linear-axi checkbox list ${shellArg(target.ref)}`);
  const toChange = selected.filter((item) => item.checked !== checked);
  const changedIndexes = new Set(toChange.map((item) => item.index));
  const help = renderHelp(getSuggestions({ domain: "checkbox", action, id: target.ref, ctx }));

  const resultRows = (items: CheckboxItem[]) =>
    items.map((item) => ({
      index: item.index,
      checked,
      changed: changedIndexes.has(item.index),
      text: item.text,
    }));
  const resultSchema: FieldDef[] = [field("index"), boolYesNo("checked"), boolYesNo("changed"), field("text")];

  if (toChange.length === 0) {
    return renderOutput([
      targetBlock(target, { message: `Already ${checked ? "checked" : "unchecked"}` }),
      renderList("checkboxes", resultRows(selected), resultSchema),
      help,
    ]);
  }

  if (target.kind === "comment" && !target.author?.isMe) {
    const by = target.author ? ` (written by ${target.author.name})` : "";
    throw new AxiError(`Only your own comments can be edited; comment ${target.ref}${by} is not yours`, "FORBIDDEN", [
      target.issue
        ? `Run \`linear-axi issue comment ${shellArg(target.issue)} --body "..."\` to reply instead`
        : "Ask the comment's author to update it",
    ]);
  }

  // Linear has no conditional update: re-read just before writing and refuse
  // to overwrite if the body changed since it was parsed.
  const fresh = target.kind === "issue" ? await fetchIssueTarget(target.id) : await fetchCommentTarget(target.id);
  if (!fresh || fresh.body !== target.body) {
    throw new AxiError(
      `The ${describeTarget(target)} changed while updating checkboxes; nothing was written`,
      "UNKNOWN",
      [`Run \`linear-axi checkbox list ${shellArg(target.ref)}\` and retry with current indexes`],
    );
  }

  const body = setCheckboxes(target.body, toChange, checked);
  if (target.kind === "issue") {
    await gqlQuery<{ issueUpdate: { success: boolean } }>(
      `mutation($id: String!, $input: IssueUpdateInput!) {
        issueUpdate(id: $id, input: $input) { success }
      }`,
      { id: target.id, input: { description: body } },
    );
  } else {
    await gqlQuery<{ commentUpdate: { success: boolean } }>(
      `mutation($id: String!, $input: CommentUpdateInput!) {
        commentUpdate(id: $id, input: $input) { success }
      }`,
      { id: target.id, input: { body } },
    );
  }

  return renderOutput([
    targetBlock(target, { changed: toChange.length }),
    renderList("checkboxes", resultRows(selected), resultSchema),
    help,
  ]);
}

// ---------------------------------------------------------------------------
// dispatcher

export async function checkboxCommand(args: string[], ctx?: LinearContext): Promise<string> {
  const sub = args[0];
  if (!sub || sub === "--help") return CHECKBOX_HELP;

  switch (sub) {
    case "list":
      return listCheckboxes(args, ctx);
    case "check":
      return setCheckboxState(args, true, ctx);
    case "uncheck":
      return setCheckboxState(args, false, ctx);
    default:
      return renderError(`Unknown checkbox subcommand: ${sub}`, "VALIDATION_ERROR", [
        "Run `linear-axi checkbox --help` for usage",
      ]);
  }
}
