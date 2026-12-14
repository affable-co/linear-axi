import type { LinearContext } from "./context.js";

/**
 * Contextual next-step suggestions (AXI principle 9).
 *
 * One ordered table; first match wins. Every line is a complete runnable
 * command with placeholders (<id>, "...") for runtime values. Terminal
 * actions return [] — suggestions on self-contained output are noise.
 */
export interface SuggestionContext {
  domain: string;
  action: string;
  /** Workflow state *type* for state-aware suggestions (e.g. started, completed). */
  state?: string;
  isEmpty?: boolean;
  /** Project name for project-scoped entities such as milestones. */
  project?: string;
  /** The entity identifier for substitution (e.g. ABC-123). */
  id?: string | number;
  /** The team in scope is retired, so it accepts no new issues. */
  teamRetired?: boolean;
  ctx?: LinearContext;
}

type SuggestionEntry = {
  match: (c: SuggestionContext) => boolean;
  lines: (c: SuggestionContext) => string[];
};

/** Quote an arbitrary value as one POSIX-shell argument. */
export function shellArg(value: string | number): string {
  const stringValue = String(value);
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(stringValue)) return stringValue;
  return `'${stringValue.replace(/'/g, `'\\''`)}'`;
}

/**
 * Append ` --team KEY` only when the team came from an explicit flag or env —
 * auto-detected sources (.linear.toml, git branch) re-resolve on the next
 * invocation without help.
 */
function teamFlag(c: SuggestionContext): string {
  const team = c.ctx?.team;
  if (team && (team.source === "flag" || team.source === "env")) {
    return ` --team ${shellArg(team.team)}`;
  }
  return "";
}

const OPEN_TYPES = new Set(["triage", "backlog", "unstarted", "started"]);

const table: SuggestionEntry[] = [
  // Home
  {
    match: (c) => c.domain === "home",
    lines: () => [
      "Run `linear-axi <command> <subcommand>` — commands: issue, checkbox, project, milestone, cycle, team, state, label, user, doc, search",
    ],
  },

  // Issue list
  {
    match: (c) => c.domain === "issue" && c.action === "list" && !c.isEmpty,
    lines: (c) => [
      `Run \`linear-axi issue view <id>\` to view details`,
      ...(c.teamRetired ? [] : [`Run \`linear-axi issue create${teamFlag(c) || " --team <key>"} --title "..."\` to create`]),
    ],
  },
  {
    match: (c) => c.domain === "issue" && c.action === "list" && c.isEmpty === true,
    lines: (c) => [
      ...(c.teamRetired
        ? []
        : [`Run \`linear-axi issue create${teamFlag(c) || " --team <key>"} --title "..."\` to create an issue`]),
      `Run \`linear-axi issue list${teamFlag(c)} --state completed\` to see completed issues`,
    ],
  },

  // Issue view — open-ish states
  {
    match: (c) => c.domain === "issue" && c.action === "view" && OPEN_TYPES.has(c.state ?? ""),
    lines: (c) => [
      `Run \`linear-axi issue comment ${shellArg(c.id ?? "<id>")} --body "..."\` to comment`,
      `Run \`linear-axi issue update ${shellArg(c.id ?? "<id>")} --state <state>\` to change state`,
      `Run \`linear-axi issue start ${shellArg(c.id ?? "<id>")}\` to assign yourself and create the git branch`,
      `Run \`linear-axi issue close ${shellArg(c.id ?? "<id>")}\` to close`,
      `Run \`linear-axi checkbox list ${shellArg(c.id ?? "<id>")}\` to check off description checkboxes`,
    ],
  },
  // Issue view — completed/canceled
  {
    match: (c) => c.domain === "issue" && c.action === "view",
    lines: (c) => [
      `Run \`linear-axi issue reopen ${shellArg(c.id ?? "<id>")}\` to reopen`,
      `Run \`linear-axi issue comment ${shellArg(c.id ?? "<id>")} --body "..."\` to comment`,
    ],
  },

  // Issue create / update / state changes
  {
    match: (c) => c.domain === "issue" && c.action === "create",
    lines: (c) => [
      `Run \`linear-axi issue view ${shellArg(c.id ?? "<id>")}\` to see the full issue`,
      `Run \`linear-axi issue start ${shellArg(c.id ?? "<id>")}\` to assign yourself and create the git branch`,
    ],
  },
  {
    match: (c) =>
      c.domain === "issue" && ["update", "close", "reopen"].includes(c.action),
    lines: (c) => [`Run \`linear-axi issue view ${shellArg(c.id ?? "<id>")}\` to see the updated issue`],
  },
  {
    match: (c) => c.domain === "issue" && c.action === "comment",
    lines: (c) => [`Run \`linear-axi issue comments ${shellArg(c.id ?? "<id>")}\` to see the thread`],
  },
  {
    match: (c) => c.domain === "issue" && c.action === "comments",
    lines: (c) => [
      `Run \`linear-axi issue comment ${shellArg(c.id ?? "<id>")} --body "..."\` to comment`,
      `Run \`linear-axi issue comment ${shellArg(c.id ?? "<id>")} --body "..." --reply-to <comment-id>\` to reply in a thread`,
      "Run `linear-axi checkbox list <comment-id>` to check off a comment's checkboxes",
    ],
  },

  // Checkboxes (issue descriptions and comments)
  {
    match: (c) => c.domain === "checkbox" && c.action === "list" && !c.isEmpty,
    lines: (c) => [
      `Run \`linear-axi checkbox check ${shellArg(c.id ?? "<id>")} --index <n>\` to check items (repeatable)`,
      `Run \`linear-axi checkbox uncheck ${shellArg(c.id ?? "<id>")} --match "..."\` to uncheck by text`,
    ],
  },
  {
    match: (c) => c.domain === "checkbox" && ["check", "uncheck"].includes(c.action),
    lines: (c) => [`Run \`linear-axi checkbox list ${shellArg(c.id ?? "<id>")}\` to see all checkboxes`],
  },
  {
    match: (c) => c.domain === "issue" && c.action === "start",
    lines: (c) => [
      `Run \`linear-axi issue view ${shellArg(c.id ?? "<id>")}\` to see the issue`,
      `Run \`linear-axi issue close ${shellArg(c.id ?? "<id>")}\` when the work ships`,
    ],
  },

  // Projects
  {
    match: (c) => c.domain === "project" && c.action === "list" && !c.isEmpty,
    lines: () => [
      "Run `linear-axi project view <name>` for progress and details",
      "Run `linear-axi issue list --project <name>` to see a project's issues",
    ],
  },
  {
    match: (c) => c.domain === "project" && c.action === "list" && c.isEmpty === true,
    lines: () => ['Run `linear-axi project create --name "..." --team <key>` to create a project'],
  },
  {
    match: (c) => c.domain === "project" && c.action === "view",
    lines: (c) => [
      `Run \`linear-axi issue list --project ${shellArg(c.id ?? "<name>")}\` to see its issues`,
      `Run \`linear-axi milestone list --project ${shellArg(c.id ?? "<name>")}\` to see its milestones`,
    ],
  },
  {
    match: (c) => c.domain === "project" && ["create", "update"].includes(c.action),
    lines: (c) => [`Run \`linear-axi project view ${shellArg(c.id ?? "<name>")}\` to see the project`],
  },

  // Milestones (always project-scoped)
  {
    match: (c) => c.domain === "milestone" && c.action === "list" && !c.isEmpty,
    lines: (c) => [
      `Run \`linear-axi milestone view <name> --project ${shellArg(c.project ?? "<project>")}\` for progress and issue counts`,
      `Run \`linear-axi issue list --project ${shellArg(c.project ?? "<project>")} --milestone <name>\` to see a milestone's issues`,
    ],
  },
  {
    match: (c) => c.domain === "milestone" && c.action === "list" && c.isEmpty === true,
    lines: (c) => [
      `Run \`linear-axi milestone create --project ${shellArg(c.project ?? "<project>")} --name "..."\` to create a milestone`,
    ],
  },
  {
    match: (c) => c.domain === "milestone" && c.action === "view",
    lines: (c) => [
      `Run \`linear-axi issue list --project ${shellArg(c.project ?? "<project>")} --milestone ${shellArg(c.id ?? "<name>")}\` to see its issues`,
      `Run \`linear-axi issue update <id> --milestone ${shellArg(c.id ?? "<name>")}\` to assign an issue in the same project`,
    ],
  },
  {
    match: (c) => c.domain === "milestone" && ["create", "update"].includes(c.action),
    lines: (c) => [
      `Run \`linear-axi milestone view ${shellArg(c.id ?? "<name>")} --project ${shellArg(c.project ?? "<project>")}\` to see the milestone`,
      `Run \`linear-axi issue update <id> --milestone ${shellArg(c.id ?? "<name>")}\` to assign an issue in the same project`,
    ],
  },

  // Cycles
  {
    match: (c) => c.domain === "cycle" && c.action === "list",
    lines: (c) => [
      `Run \`linear-axi cycle view current${teamFlag(c) || " --team <key>"}\` for the active cycle`,
      `Run \`linear-axi issue list --cycle current${teamFlag(c)}\` to see current-cycle issues`,
    ],
  },
  {
    match: (c) => c.domain === "cycle" && c.action === "view",
    lines: (c) => [
      `Run \`linear-axi issue list --cycle ${shellArg(c.id ?? "current")}${teamFlag(c)}\` to see its issues`,
    ],
  },

  // Teams / states / labels / users
  {
    match: (c) => c.domain === "team" && c.action === "list",
    lines: () => ["Run `linear-axi team view <key>` for states, labels, and members"],
  },
  {
    match: (c) => c.domain === "team" && c.action === "view",
    lines: (c) => [
      `Run \`linear-axi issue list --team ${shellArg(c.id ?? "<key>")}\` to see the team's issues`,
      `Run \`linear-axi cycle view current --team ${shellArg(c.id ?? "<key>")}\` for the active cycle`,
    ],
  },
  {
    match: (c) => c.domain === "state" && c.action === "list",
    lines: () => ["Run `linear-axi issue update <id> --state <state>` to move an issue"],
  },
  {
    match: (c) => c.domain === "label" && c.action === "list",
    lines: (c) => [`Run \`linear-axi issue list${teamFlag(c)} --label <name>\` to filter by label`],
  },
  {
    match: (c) => c.domain === "user" && c.action === "list",
    lines: (c) => [`Run \`linear-axi issue list${teamFlag(c)} --assignee <name>\` to see a user's issues`],
  },

  // Docs
  {
    match: (c) => c.domain === "doc" && c.action === "list" && !c.isEmpty,
    lines: () => ["Run `linear-axi doc view <id>` to read a document"],
  },
  {
    match: (c) => c.domain === "doc" && c.action === "list" && c.isEmpty === true,
    lines: () => ['Run `linear-axi doc create --title "..." --body "..."` to create a document'],
  },
  {
    match: (c) => c.domain === "doc" && ["create", "update"].includes(c.action),
    lines: (c) => [`Run \`linear-axi doc view ${shellArg(c.id ?? "<id>")}\` to read the document`],
  },

  // Search
  {
    match: (c) => c.domain === "search" && !c.isEmpty,
    lines: () => ["Run `linear-axi issue view <id>` to open a result"],
  },
  {
    match: (c) => c.domain === "search" && c.isEmpty === true,
    lines: (c) => [
      `Run \`linear-axi issue list${teamFlag(c)}\` to browse issues instead`,
    ],
  },
];

export function getSuggestions(context: SuggestionContext): string[] {
  for (const entry of table) {
    if (entry.match(context)) {
      return entry.lines(context);
    }
  }
  return [];
}
