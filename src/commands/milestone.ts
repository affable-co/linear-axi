import { resolveProjectScope, type LinearContext } from "../context.js";
import { getFlag, takeFlag, takeBoolFlag, getPositional, rejectUnknownFlags } from "../args.js";
import { takeBody, truncateBody } from "../body.js";
import { parseDueDate } from "../dates.js";
import { AxiError } from "../errors.js";
import { parseFields, type ExtraFieldSpec } from "../fields.js";
import { formatCountLine } from "../format.js";
import { gqlQuery } from "../linear.js";
import {
  isUuid,
  projectMilestones,
  resolveMilestone,
  resolveProject,
  type ResolvedRef,
} from "../resolve.js";
import { getSuggestions } from "../suggestions.js";
import {
  custom,
  field,
  relativeTime,
  renderDetail,
  renderError,
  renderHelp,
  renderList,
  renderOutput,
  type FieldDef,
} from "../toon.js";

export const MILESTONE_HELP = `usage: linear-axi milestone <subcommand> [args] [flags]
subcommands[4]:
  list, view <name|uuid>, create, update <name|uuid>
list flags{3}: --project <name|uuid>, --limit <n> (default 50), --fields <a,b,c> (list only)
view flags{2}: --project <name|uuid>, --full (untruncated description)
create flags{4}: --project <name|uuid>, --name (required), --body/--body-file, --target <YYYY-MM-DD>
update flags{4}: --project <name|uuid>, --name, --body/--body-file, --target <YYYY-MM-DD|none>
notes:
  Milestones belong to one project. --project falls back to LINEAR_PROJECT or .linear.toml project_id.
  Milestone names resolve case-insensitively within the project; a milestone UUID needs no project.
  create is idempotent: an existing milestone with the same name is returned unchanged.
  Extra --fields for list: id, description, created, updated.
  Assign issues with \`issue create|update --milestone <name|none>\`; filter with \`issue list --milestone\`.
examples:
  linear-axi milestone list --project "Q3 Launch"
  linear-axi milestone view Beta --project "Q3 Launch"
  linear-axi milestone create --project "Q3 Launch" --name Beta --target 2026-08-15
  linear-axi milestone update Beta --project "Q3 Launch" --target none
`;

const STATUS_NAMES: Record<string, string> = {
  unstarted: "unstarted",
  next: "next",
  overdue: "overdue",
  done: "done",
};

function progressPercent(m: { progress?: number }): string {
  return `${Math.round((m.progress ?? 0) * 100)}%`;
}

const statusDef = custom("status", (m) => STATUS_NAMES[String(m.status)] ?? m.status ?? "unknown");
const targetDef = custom("target", (m) => m.targetDate ?? "none");

/** Project scope for milestone commands: --project, else the ambient project. */
async function requireProject(
  args: string[],
  command: string,
  ctx?: LinearContext,
): Promise<ResolvedRef> {
  const scope = resolveProjectScope(takeFlag(args, "--project"), ctx);
  if (scope?.type !== "named") {
    throw new AxiError(`${command} needs a project. Pass --project <name>`, "VALIDATION_ERROR", [
      "Run `linear-axi project list` to see available projects",
      "Or set LINEAR_PROJECT / .linear.toml project_id for an ambient default",
    ]);
  }
  return resolveProject(scope.name);
}

// ---------------------------------------------------------------------------
// list

const LIST_FLAGS = ["--project", "--limit", "--fields"];

const listSchema: FieldDef[] = [field("name"), statusDef, custom("progress", progressPercent), targetDef];

const LIST_EXTRA_FIELDS: Record<string, ExtraFieldSpec> = {
  id: { selection: "id", def: field("id") },
  description: {
    selection: "description",
    def: custom("description", (m) => truncateBody(m.description, 120) || "none"),
  },
  created: { selection: "createdAt", def: relativeTime("createdAt", "created") },
  updated: { selection: "updatedAt", def: relativeTime("updatedAt", "updated") },
};

async function listMilestones(args: string[], ctx?: LinearContext): Promise<string> {
  rejectUnknownFlags(args.slice(1), "milestone list", LIST_FLAGS);
  const limitRaw = getFlag(args, "--limit");
  const limit = limitRaw ? Math.min(Math.max(parseInt(limitRaw, 10) || 50, 1), 250) : 50;
  const { extraDefs, extraSelections } = parseFields(getFlag(args, "--fields"), LIST_EXTRA_FIELDS);
  const project = await requireProject(args, "milestone list", ctx);

  const selections = ["name", "status", "progress", "targetDate", "sortOrder", ...extraSelections];
  const data = await gqlQuery<{
    project: {
      name: string;
      projectMilestones: { nodes: Record<string, unknown>[]; pageInfo: { hasNextPage: boolean } };
    } | null;
  }>(
    `query($id: String!, $first: Int!) { project(id: $id) {
      name
      projectMilestones(first: $first) {
        nodes { ${[...new Set(selections)].join(" ")} }
        pageInfo { hasNextPage }
      }
    } }`,
    { id: project.id, first: limit },
  );
  if (!data.project) {
    throw new AxiError(`Project ${project.name} not found`, "NOT_FOUND", [
      "Run `linear-axi project list` to see available projects",
    ]);
  }

  const projectName = data.project.name;
  const milestones = [...data.project.projectMilestones.nodes].sort(
    (a, b) => Number(a["sortOrder"] ?? 0) - Number(b["sortOrder"] ?? 0),
  );
  const hasMore = data.project.projectMilestones.pageInfo.hasNextPage;
  const blocks: string[] = [];

  if (milestones.length === 0) {
    blocks.push(`milestones: 0 found in project ${projectName}`);
  } else {
    blocks.push(formatCountLine({ count: milestones.length, limit, hasMore }));
    blocks.push(`scope: project ${projectName}`);
    blocks.push(renderList("milestones", milestones, [...listSchema, ...extraDefs]));
  }

  const hints: string[] = [];
  if (hasMore) hints.push(`Run \`linear-axi milestone list --limit ${Math.min(limit * 2, 250)}\` to see more`);
  blocks.push(
    renderHelp([
      ...hints,
      ...getSuggestions({
        domain: "milestone",
        action: "list",
        isEmpty: milestones.length === 0,
        project: projectName,
        ctx,
      }),
    ]),
  );
  return renderOutput(blocks);
}

// ---------------------------------------------------------------------------
// view

const VIEW_FLAGS = ["--project", "--full"];

async function viewMilestone(args: string[], ctx?: LinearContext): Promise<string> {
  rejectUnknownFlags(args.slice(1), "milestone view", VIEW_FLAGS);
  const ref = requireRef(args, ["--project"]);
  const full = takeBoolFlag(args, "--full");
  const id = await resolveMilestoneRef(ref, args, "milestone view", ctx);

  const data = await gqlQuery<{ projectMilestone: Record<string, unknown> | null }>(
    `query($id: String!) { projectMilestone(id: $id) {
      id name description targetDate status progress updatedAt
      project { name }
      issues(first: 100) { nodes { state { type } } pageInfo { hasNextPage } }
    } }`,
    { id },
  );
  if (!data.projectMilestone) {
    throw new AxiError(`Milestone ${ref} not found`, "NOT_FOUND", [
      "Run `linear-axi milestone list --project <name>` to see milestones",
    ]);
  }
  const milestone = data.projectMilestone;
  const issues = milestone["issues"] as
    | { nodes: { state?: { type?: string } }[]; pageInfo: { hasNextPage: boolean } }
    | undefined;
  const issueNodes = issues?.nodes ?? [];
  const more = issues?.pageInfo.hasNextPage ?? false;
  // Exact counts render as numbers; a capped page renders as "100+".
  const count = (n: number): number | string => (more ? `${n}+` : n);
  const done = issueNodes.filter((i) => i.state?.type === "completed").length;
  const projectName = (milestone["project"] as { name?: string } | null)?.name ?? "unknown";

  const schema: FieldDef[] = [
    field("name"),
    custom("project", () => projectName),
    statusDef,
    custom("progress", progressPercent),
    targetDef,
    custom("issues", () => count(issueNodes.length)),
    custom("completed", () => count(done)),
    field("id"),
    relativeTime("updatedAt", "updated"),
    custom("description", (m) => (full ? (m.description ?? "") : truncateBody(m.description, 1200))),
  ];

  return renderOutput([
    renderDetail("milestone", milestone, schema),
    renderHelp(
      getSuggestions({
        domain: "milestone",
        action: "view",
        id: String(milestone["name"]),
        project: projectName,
        ctx,
      }),
    ),
  ]);
}

// ---------------------------------------------------------------------------
// create — idempotent by name within the project

const CREATE_FLAGS = ["--project", "--name", "--body", "--body-file", "--target"];

async function createMilestone(args: string[], ctx?: LinearContext): Promise<string> {
  rejectUnknownFlags(args.slice(1), "milestone create", CREATE_FLAGS);
  const name = takeFlag(args, "--name");
  if (!name) {
    throw new AxiError("--name is required", "VALIDATION_ERROR", [
      'Run `linear-axi milestone create --project <name> --name "..."`',
    ]);
  }
  const body = takeBody(args, { valueBoundaryFlags: CREATE_FLAGS });
  const target = takeFlag(args, "--target");
  const targetDate = target ? parseDueDate(target, "--target") : undefined;
  const project = await requireProject(args, "milestone create", ctx);

  // Read-check-write: a duplicate name would make later name lookups ambiguous.
  const { project: resolvedProject, milestones } = await projectMilestones(project);
  const existing = milestones.find((m) => m.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    return renderOutput([
      renderDetail(
        "milestone",
        { ...existing, _message: `Already exists in project ${resolvedProject.name} (no-op)` },
        [field("name"), custom("project", () => resolvedProject.name), targetDef, field("id"), field("_message", "message")],
      ),
      renderHelp(
        getSuggestions({
          domain: "milestone",
          action: "create",
          id: existing.name,
          project: resolvedProject.name,
          ctx,
        }),
      ),
    ]);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mutation input is dynamic
  const input: Record<string, any> = { projectId: resolvedProject.id, name };
  if (body) input["description"] = body;
  if (targetDate) input["targetDate"] = targetDate;

  const data = await gqlQuery<{
    projectMilestoneCreate: { success: boolean; projectMilestone: Record<string, unknown> };
  }>(
    `mutation($input: ProjectMilestoneCreateInput!) {
      projectMilestoneCreate(input: $input) {
        success
        projectMilestone { id name targetDate project { name } }
      }
    }`,
    { input },
  );

  const milestone = data.projectMilestoneCreate.projectMilestone;
  const projectName = (milestone["project"] as { name?: string } | null)?.name ?? resolvedProject.name;
  return renderOutput([
    renderDetail("milestone", milestone, [
      field("name"),
      custom("project", () => projectName),
      targetDef,
      field("id"),
    ]),
    renderHelp(
      getSuggestions({ domain: "milestone", action: "create", id: String(milestone["name"]), project: projectName, ctx }),
    ),
  ]);
}

// ---------------------------------------------------------------------------
// update

const UPDATE_FLAGS = ["--project", "--name", "--body", "--body-file", "--target"];

async function updateMilestone(args: string[], ctx?: LinearContext): Promise<string> {
  rejectUnknownFlags(args.slice(1), "milestone update", UPDATE_FLAGS);
  const ref = requireRef(args, UPDATE_FLAGS);

  // Parse and validate every field before resolving or mutating.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mutation input is dynamic
  const input: Record<string, any> = {};
  const echo: FieldDef[] = [field("name")];

  const name = takeFlag(args, "--name");
  if (name) input["name"] = name;

  const body = takeBody(args, { valueBoundaryFlags: UPDATE_FLAGS });
  if (body !== undefined) {
    input["description"] = body;
    echo.push(custom("description", (m) => truncateBody(m.description, 200) || "none"));
  }

  const target = takeFlag(args, "--target");
  if (target === "none") input["targetDate"] = null;
  else if (target) input["targetDate"] = parseDueDate(target, "--target");
  if (target) echo.push(targetDef);

  if (Object.keys(input).length === 0) {
    throw new AxiError("Nothing to update — pass at least one field flag", "VALIDATION_ERROR", [
      `Run \`linear-axi milestone update ${ref} --target <YYYY-MM-DD>\` (see \`milestone --help\` for all flags)`,
    ]);
  }

  const id = await resolveMilestoneRef(ref, args, "milestone update", ctx);
  const data = await gqlQuery<{
    projectMilestoneUpdate: { success: boolean; projectMilestone: Record<string, unknown> };
  }>(
    `mutation($id: String!, $input: ProjectMilestoneUpdateInput!) {
      projectMilestoneUpdate(id: $id, input: $input) {
        success
        projectMilestone { id name description targetDate project { name } }
      }
    }`,
    { id, input },
  );

  const milestone = data.projectMilestoneUpdate.projectMilestone;
  const projectName = (milestone["project"] as { name?: string } | null)?.name ?? "unknown";
  return renderOutput([
    renderDetail("milestone", milestone, [...echo, custom("project", () => projectName), field("id")]),
    renderHelp(
      getSuggestions({ domain: "milestone", action: "update", id: String(milestone["name"]), project: projectName, ctx }),
    ),
  ]);
}

// ---------------------------------------------------------------------------
// shared helpers + dispatcher

function requireRef(args: string[], valueTakingFlags: readonly string[]): string {
  const ref = getPositional(args, 1, valueTakingFlags);
  if (!ref) {
    throw new AxiError("Missing milestone name or uuid", "VALIDATION_ERROR", [
      "Run `linear-axi milestone list --project <name>` to see milestones",
    ]);
  }
  return ref;
}

/** UUIDs need no project; names resolve within --project or the ambient project. */
async function resolveMilestoneRef(
  ref: string,
  args: string[],
  command: string,
  ctx?: LinearContext,
): Promise<string> {
  if (isUuid(ref)) return ref;
  const project = await requireProject(args, command, ctx);
  return (await resolveMilestone(ref, project)).id;
}

export async function milestoneCommand(args: string[], ctx?: LinearContext): Promise<string> {
  const sub = args[0];
  if (!sub || sub === "--help") return MILESTONE_HELP;

  switch (sub) {
    case "list":
      return listMilestones(args, ctx);
    case "view":
      return viewMilestone(args, ctx);
    case "create":
      return createMilestone(args, ctx);
    case "update":
      return updateMilestone(args, ctx);
    default:
      return renderError(`Unknown milestone subcommand: ${sub}`, "VALIDATION_ERROR", [
        "Run `linear-axi milestone --help` for usage",
      ]);
  }
}
