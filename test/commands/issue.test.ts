import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("../../src/linear.js", () => ({
  gqlQuery: vi.fn(),
}));

vi.mock("../../src/resolve.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/resolve.js")>();
  return {
    ...actual,
    // Keep normalizeIssueRef / isUuid real; stub the async resolvers.
    resolveTeam: vi.fn(),
    resolveUser: vi.fn(),
    resolveAgent: vi.fn(),
    resolveState: vi.fn(),
    resolveLabel: vi.fn(),
    resolveProject: vi.fn(),
    resolveCycle: vi.fn(),
    resolveMilestone: vi.fn(),
    projectMilestones: vi.fn(),
  };
});

vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
}));

import { execFile } from "node:child_process";
import { gqlQuery } from "../../src/linear.js";
import {
  resolveTeam,
  resolveUser,
  resolveAgent,
  resolveState,
  resolveLabel,
  resolveProject,
  resolveCycle,
  resolveMilestone,
  projectMilestones,
} from "../../src/resolve.js";
import { issueCommand, ISSUE_HELP } from "../../src/commands/issue.js";
import { AxiError } from "../../src/errors.js";
import type { LinearContext } from "../../src/context.js";

const mockedGql = vi.mocked(gqlQuery);
const mockedResolveTeam = vi.mocked(resolveTeam);
const mockedResolveUser = vi.mocked(resolveUser);
const mockedResolveAgent = vi.mocked(resolveAgent);
const mockedResolveState = vi.mocked(resolveState);
const mockedResolveLabel = vi.mocked(resolveLabel);
const mockedResolveProject = vi.mocked(resolveProject);
const mockedResolveCycle = vi.mocked(resolveCycle);
const mockedResolveMilestone = vi.mocked(resolveMilestone);
const mockedProjectMilestones = vi.mocked(projectMilestones);
const mockedExecFile = vi.mocked(execFile);

const TEAM = { id: "team-uuid", key: "ENG", name: "Engineering" };
const teamCtx: LinearContext = { team: { team: "ENG", source: "flag" } };

interface CoreOverrides {
  identifier?: string;
  stateType?: string;
  stateName?: string;
  assignee?: { id: string; displayName: string } | null;
  branchName?: string;
  project?: { id: string; name: string } | null;
  projectMilestone?: { id: string; name: string } | null;
}

function coreResponse(o: CoreOverrides = {}) {
  return {
    issue: {
      id: "issue-node-id",
      identifier: o.identifier ?? "ENG-1",
      title: "Fix login",
      url: "https://linear.app/acme/issue/ENG-1",
      branchName: o.branchName ?? "eng-1-fix-login",
      state: { id: "st-1", name: o.stateName ?? "Todo", type: o.stateType ?? "unstarted" },
      assignee: o.assignee === undefined ? null : o.assignee,
      team: { id: TEAM.id, key: TEAM.key, name: TEAM.name },
      project: o.project ?? null,
      projectMilestone: o.projectMilestone ?? null,
    },
  };
}

const updateResponse = {
  issueUpdate: {
    success: true,
    issue: { identifier: "ENG-1", state: { name: "Done", type: "completed" }, assignee: { displayName: "Me" } },
  },
};

async function withBodyFile<T>(body: string, fn: (file: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "linear-axi-issue-body-"));
  try {
    const file = join(dir, "body.md");
    writeFileSync(file, body, "utf8");
    return await fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  mockedResolveTeam.mockResolvedValue(TEAM);
  // Default git stub: every git call "succeeds".
  mockedExecFile.mockImplementation(((_cmd: string, _args: string[], _opts: unknown, cb: unknown) => {
    (cb as (e: Error | null, out: string, err: string) => void)(null, "", "");
    return {} as never;
  }) as never);
});

describe("issueCommand router", () => {
  it("returns help for --help", async () => {
    expect(await issueCommand(["--help"], teamCtx)).toContain(ISSUE_HELP);
  });
  it("returns help when no subcommand is given", async () => {
    expect(await issueCommand([], teamCtx)).toContain(ISSUE_HELP);
  });
  it("returns a structured error (not a throw) for an unknown subcommand", async () => {
    const result = await issueCommand(["frobnicate"], teamCtx);
    expect(result).toContain("Unknown issue subcommand: frobnicate");
  });
});

describe("issue list", () => {
  function issuesResponse(nodes: unknown[], hasNextPage = false) {
    return { issues: { nodes, pageInfo: { hasNextPage } } };
  }
  const oneIssue = { identifier: "ENG-1", title: "T", state: { name: "Todo" }, assignee: null };

  it("builds an assignee filter for --assignee me", async () => {
    mockedResolveUser.mockResolvedValue({ id: "u-me", displayName: "Me" });
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));

    await issueCommand(["list", "--assignee", "me"], teamCtx);

    expect(mockedResolveUser).toHaveBeenCalledWith("me");
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.assignee).toEqual({ id: { eq: "u-me" } });
  });

  it("builds a null assignee filter for --assignee none without resolving a user", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    await issueCommand(["list", "--assignee", "none"], teamCtx);
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.assignee).toEqual({ null: true });
    expect(mockedResolveUser).not.toHaveBeenCalled();
  });

  it("builds a delegate filter from a resolved agent", async () => {
    mockedResolveAgent.mockResolvedValue({ id: "agent-1", displayName: "Codex" });
    mockedGql.mockResolvedValue(issuesResponse([]));
    const out = await issueCommand(["list", "--delegate", "codex"], teamCtx);
    expect(mockedResolveAgent).toHaveBeenCalledWith("codex");
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.delegate).toEqual({ id: { eq: "agent-1" } });
    expect(out).toContain("delegate: Codex");
  });

  it("builds a null delegate filter for --delegate none without resolving an agent", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    await issueCommand(["list", "--delegate", "none"], teamCtx);
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.delegate).toEqual({ null: true });
    expect(mockedResolveAgent).not.toHaveBeenCalled();
  });

  it("exposes delegate as an extra --fields value", async () => {
    mockedGql.mockResolvedValue(issuesResponse([{ ...oneIssue, delegate: { displayName: "Codex" } }]));
    const out = await issueCommand(["list", "--fields", "delegate"], teamCtx);
    expect(mockedGql.mock.calls[0][0]).toContain("delegate { displayName }");
    expect(out).toContain("Codex");
  });

  it("uses a type filter for a state-type value without resolving a state", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    await issueCommand(["list", "--state", "started"], teamCtx);
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.state).toEqual({ type: { eq: "started" } });
    expect(mockedResolveState).not.toHaveBeenCalled();
  });

  it("resolves a named state to an id filter when a team is in context", async () => {
    mockedResolveState.mockResolvedValue({ id: "st-x", name: "In Review", type: "started" });
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    await issueCommand(["list", "--state", "In Review"], teamCtx);
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.state).toEqual({ id: { eq: "st-x" } });
  });

  it("filters a named state by name when there is no team context", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    await issueCommand(["list", "--state", "In Review"]);
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.state).toEqual({ name: { eqIgnoreCase: "In Review" } });
  });

  it("maps --priority to its numeric filter", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    await issueCommand(["list", "--priority", "high"], teamCtx);
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.priority).toEqual({ eq: 2 });
  });

  it("converts --updated-since to an ISO duration filter", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    await issueCommand(["list", "--updated-since", "2w"], teamCtx);
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.updatedAt).toEqual({ gt: "-P2W" });
  });

  it("clamps --limit to the 250 ceiling", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    await issueCommand(["list", "--limit", "999"], teamCtx);
    expect((mockedGql.mock.calls[0][1] as { first: number }).first).toBe(250);
  });

  it("passes a small --limit through", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    await issueCommand(["list", "--limit", "5"], teamCtx);
    expect((mockedGql.mock.calls[0][1] as { first: number }).first).toBe(5);
  });

  it("emits a scope line describing the active filters", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    const result = await issueCommand(["list", "--priority", "high"], teamCtx);
    expect(result).toContain("scope:");
    expect(result).toContain("team: ENG");
    expect(result).toContain("priority: high");
  });

  it("applies ambient project context when --project is omitted", async () => {
    mockedResolveProject.mockResolvedValue({ id: "p1", name: "Ship" });
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    const ctx: LinearContext = {
      ...teamCtx,
      project: { project: "Ship", source: "env" },
    };
    await issueCommand(["list"], ctx);
    expect(mockedResolveProject).toHaveBeenCalledWith("Ship");
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.project).toEqual({ id: { eq: "p1" } });
  });

  it("filters to issues with no project for --project none", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    const ctx: LinearContext = {
      ...teamCtx,
      project: { project: "Ship", source: "env" },
    };
    await issueCommand(["list", "--project", "none"], ctx);
    expect(mockedResolveProject).not.toHaveBeenCalled();
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.project).toEqual({ null: true });
  });

  it("ignores ambient project with --project any", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    const ctx: LinearContext = {
      ...teamCtx,
      project: { project: "Ship", source: "env" },
    };
    await issueCommand(["list", "--project", "any"], ctx);
    expect(mockedResolveProject).not.toHaveBeenCalled();
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.project).toBeUndefined();
  });

  it("filters to direct children for --parent <id>", async () => {
    mockedGql
      .mockResolvedValueOnce(coreResponse({ identifier: "ENG-1" }))
      .mockResolvedValueOnce(issuesResponse([oneIssue]));
    const result = await issueCommand(["list", "--parent", "eng-1"], teamCtx);
    expect(result).toContain("parent: ENG-1");
    const vars = mockedGql.mock.calls[1][1] as { filter: Record<string, unknown> };
    expect(vars.filter.parent).toEqual({ id: { eq: "issue-node-id" } });
  });

  it("filters to issues with no parent for --parent none", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
    const result = await issueCommand(["list", "--parent", "none"], teamCtx);
    expect(result).toContain("parent: none");
    const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
    expect(vars.filter.parent).toEqual({ null: true });
    expect(mockedGql).toHaveBeenCalledTimes(1);
  });

  it("threads relation --fields into the query and renders comma-separated ids", async () => {
    mockedGql.mockResolvedValue(
      issuesResponse([
        {
          identifier: "ENG-2",
          title: "Child",
          state: { name: "Todo" },
          assignee: null,
          relations: { nodes: [{ id: "r1", type: "blocks", relatedIssue: { identifier: "ENG-9" } }] },
          inverseRelations: {
            nodes: [{ id: "r2", type: "blocks", issue: { identifier: "ENG-8" } }],
          },
        },
      ]),
    );
    const result = await issueCommand(["list", "--fields", "blocked_by,blocks"], teamCtx);
    const query = mockedGql.mock.calls[0][0] as string;
    expect(query).toContain("relations(first: 50)");
    expect(query).toContain("inverseRelations(first: 50)");
    expect(result).toContain("blocked_by,blocks");
    expect(result).toMatch(/ENG-2,Child,Todo,unassigned,ENG-8,ENG-9/);
  });

  it("echoes the filters in the empty state", async () => {
    mockedGql.mockResolvedValue(issuesResponse([]));
    const result = await issueCommand(["list", "--priority", "high"], teamCtx);
    expect(result).toContain("issues: 0 found matching");
    expect(result).toContain("team: ENG");
    expect(result).toContain("priority: high");
  });

  it("renders a (more available) count line when there is a next page", async () => {
    mockedGql.mockResolvedValue(issuesResponse([oneIssue], true));
    const result = await issueCommand(["list"], teamCtx);
    expect(result).toContain("count: 1 (more available)");
    expect(result).toContain("issue list --limit");
  });

  describe("retired teams", () => {
    const ACTIVE = { id: TEAM.id, retiredAt: null };
    const RETIRED = { id: "old-uuid", retiredAt: "2026-06-01T00:00:00.000Z" };
    // Newest first, so retired issues interleave with active ones across every page boundary.
    const fixture = [
      { identifier: "OLD-3", team: RETIRED },
      { identifier: "ENG-3", team: ACTIVE },
      { identifier: "OLD-2", team: RETIRED },
      { identifier: "ENG-2", team: ACTIVE },
      { identifier: "OLD-1", team: RETIRED },
      { identifier: "ENG-1", team: ACTIVE },
    ];

    // A stand-in for Linear's issues connection: applies the team filter, then the page size.
    function serveIssues() {
      mockedGql.mockImplementation((async (_query: string, vars: Record<string, unknown>) => {
        const { filter, first } = vars as {
          filter: { team?: { id?: { eq: string }; retiredAt?: { null: boolean } } };
          first: number;
        };
        const rows = fixture.filter(({ team }) => {
          if (filter.team?.id && team.id !== filter.team.id.eq) return false;
          if (filter.team?.retiredAt?.null && team.retiredAt) return false;
          return true;
        });
        return issuesResponse(
          rows.slice(0, first).map((r) => ({ identifier: r.identifier, title: "T", state: { name: "Todo" }, assignee: null })),
          rows.length > first,
        );
      }) as never);
    }

    it("hides retired-team issues from an unscoped list without spending page slots on them", async () => {
      serveIssues();
      const firstPage = await issueCommand(["list", "--limit", "2"]);
      const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
      expect(vars.filter.team).toEqual({ retiredAt: { null: true } });
      expect(firstPage).toContain("count: 2 (more available)");
      expect(firstPage).toContain("ENG-3");
      expect(firstPage).toContain("ENG-2");
      expect(firstPage).not.toContain("OLD-");

      const full = await issueCommand(["list", "--limit", "3"]);
      expect(full).toContain("ENG-1");
      expect(full).not.toContain("OLD-");
      expect(full).not.toContain("more available");
    });

    it("keeps other filters alongside the retired-team exclusion", async () => {
      serveIssues();
      await issueCommand(["list", "--priority", "high"]);
      const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
      expect(vars.filter).toEqual({ team: { retiredAt: { null: true } }, priority: { eq: 2 } });
    });

    it("still lists a retired team's issues when --team names it", async () => {
      mockedResolveTeam.mockResolvedValue({ id: RETIRED.id, key: "OLD", name: "Old team" });
      serveIssues();
      const out = await issueCommand(["list"], { team: { team: "OLD", source: "flag" } });
      const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
      expect(vars.filter.team).toEqual({ id: { eq: RETIRED.id } });
      expect(out).toContain("OLD-3");
      expect(out).toContain("OLD-1");
      expect(out).not.toContain("ENG-");
    });

    it("does not hide children when --parent names an issue", async () => {
      mockedGql
        .mockResolvedValueOnce(coreResponse({ identifier: "OLD-1" }))
        .mockResolvedValueOnce(issuesResponse([oneIssue]));
      await issueCommand(["list", "--parent", "OLD-1"]);
      const vars = mockedGql.mock.calls[1][1] as { filter: Record<string, unknown> };
      expect(vars.filter.team).toBeUndefined();
      expect(vars.filter.parent).toEqual({ id: { eq: "issue-node-id" } });
    });

    it("does not suggest creating issues in a retired team", async () => {
      mockedResolveTeam.mockResolvedValue({ id: RETIRED.id, key: "OLD", name: "Old team", retired: true });
      serveIssues();
      const out = await issueCommand(["list"], { team: { team: "OLD", source: "flag" } });
      expect(out).toContain("issue view <id>");
      expect(out).not.toContain("issue create");
    });

    it("still excludes retired teams for --parent none", async () => {
      mockedGql.mockResolvedValue(issuesResponse([oneIssue]));
      await issueCommand(["list", "--parent", "none"]);
      const vars = mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> };
      expect(vars.filter.team).toEqual({ retiredAt: { null: true } });
    });
  });

  it("threads --fields selections into the query and the rendered rows", async () => {
    mockedGql.mockResolvedValue(
      issuesResponse([
        { identifier: "ENG-1", title: "T", state: { name: "Todo" }, assignee: null, labels: { nodes: [{ name: "bug" }] }, priority: 2 },
      ]),
    );
    const result = await issueCommand(["list", "--fields", "labels,priority"], teamCtx);
    const query = mockedGql.mock.calls[0][0] as string;
    expect(query).toContain("labels { nodes { name } }");
    expect(query).toContain("priority");
    expect(result).toContain("bug");
    expect(result).toContain("high");
  });

  it("rejects an unknown --fields value", async () => {
    await expect(issueCommand(["list", "--fields", "nonexistent"], teamCtx)).rejects.toThrow(AxiError);
  });

  it("rejects the renamed --status flag with a targeted hint", async () => {
    await expect(issueCommand(["list", "--status", "open"], teamCtx)).rejects.toThrow(
      /--status was renamed; use --state instead/,
    );
  });
});

describe("issue view", () => {
  function viewResponse(overrides: Record<string, unknown> = {}) {
    return {
      issue: {
        identifier: "ENG-1",
        title: "Fix login",
        description: "short body",
        url: "https://linear.app/acme/issue/ENG-1",
        branchName: "eng-1-fix",
        state: { name: "In Progress", type: "started" },
        assignee: { displayName: "Ada" },
        team: { key: "ENG" },
        project: null,
        cycle: null,
        labels: { nodes: [] },
        parent: null,
        children: { nodes: [] },
        relations: { nodes: [] },
        inverseRelations: { nodes: [] },
        comments: { nodes: [] },
        attachments: { nodes: [] },
        priority: 2,
        estimate: null,
        dueDate: null,
        updatedAt: "2026-01-01T00:00:00Z",
        ...overrides,
      },
    };
  }

  it("throws NOT_FOUND when the issue is missing", async () => {
    mockedGql.mockResolvedValue({ issue: null });
    try {
      await issueCommand(["view", "ENG-1"], teamCtx);
      expect.fail("should have thrown");
    } catch (e) {
      expect((e as AxiError).code).toBe("NOT_FOUND");
    }
  });

  it("shows the issue's delegate, or none", async () => {
    mockedGql.mockResolvedValueOnce(viewResponse({ delegate: { displayName: "Codex" } }));
    const out = await issueCommand(["view", "ENG-1"], teamCtx);
    expect(mockedGql.mock.calls[0][0]).toContain("delegate { displayName }");
    expect(out).toContain("delegate: Codex");

    mockedGql.mockResolvedValueOnce(viewResponse({ delegate: null }));
    expect(await issueCommand(["view", "ENG-1"], teamCtx)).toContain("delegate: none");
  });

  it("renders comment and sub-issue aggregate counts", async () => {
    mockedGql.mockResolvedValue(
      viewResponse({
        children: { nodes: [{ identifier: "ENG-2" }, { identifier: "ENG-3" }] },
        comments: { nodes: [{ id: "c1" }, { id: "c2" }] },
      }),
    );
    const result = await issueCommand(["view", "ENG-1"], teamCtx);
    expect(result).toContain("comments: 2");
    // TOON quotes values containing commas.
    expect(result).toMatch(/sub_issues: "?ENG-2,ENG-3"?/);
  });

  it("renders blocked_by and blocks from relations", async () => {
    mockedGql.mockResolvedValue(
      viewResponse({
        relations: {
          nodes: [{ id: "r1", type: "blocks", relatedIssue: { identifier: "ENG-9" } }],
        },
        inverseRelations: {
          nodes: [{ id: "r2", type: "blocks", issue: { identifier: "ENG-8" } }],
        },
      }),
    );
    const result = await issueCommand(["view", "ENG-1"], teamCtx);
    expect(result).toContain("blocked_by: ENG-8");
    expect(result).toContain("blocks: ENG-9");
    expect(result).toContain("relates_to: none");
    expect(result).toContain("duplicate_of: none");
  });

  it("passes the full description through with --full", async () => {
    const longDescription = "A".repeat(1500);
    mockedGql.mockResolvedValue(viewResponse({ description: longDescription }));

    const truncated = await issueCommand(["view", "ENG-1"], teamCtx);
    expect(truncated).toContain("truncated");

    mockedGql.mockResolvedValue(viewResponse({ description: longDescription }));
    const full = await issueCommand(["view", "ENG-1", "--full"], teamCtx);
    expect(full).not.toContain("truncated");
  });
});

describe("issue create", () => {
  const createResponse = {
    issueCreate: {
      success: true,
      issue: {
        identifier: "ENG-9",
        title: "New",
        url: "https://linear.app/acme/issue/ENG-9",
        state: { name: "Todo" },
        assignee: { displayName: "Me" },
        labels: { nodes: [{ name: "bug" }, { name: "ui" }] },
        project: { name: "Ship" },
        parent: { identifier: "ENG-1" },
        cycle: null,
        priority: 2,
        estimate: 2,
        dueDate: "2026-09-01",
      },
    },
  };

  it("requires a team", async () => {
    await expect(issueCommand(["create", "--title", "New"])).rejects.toThrow(/--team is required/);
    expect(mockedGql).not.toHaveBeenCalled();
  });

  it("refuses a retired team before any other work, listing active teams", async () => {
    mockedResolveTeam.mockResolvedValue({ id: "old-uuid", key: "OLD", name: "Old team", retired: true });
    mockedGql.mockResolvedValue({ teams: { nodes: [{ key: "ENG" }, { key: "DES" }] } });
    const err = await issueCommand(["create", "--title", "New"], { team: { team: "OLD", source: "flag" } }).catch((e) => e);
    expect(err).toBeInstanceOf(AxiError);
    expect((err as AxiError).code).toBe("VALIDATION_ERROR");
    expect((err as AxiError).message).toBe("Team OLD is retired and does not accept new issues. Available: ENG, DES");
    expect(mockedGql).toHaveBeenCalledTimes(1);
    expect(mockedGql.mock.calls[0][0]).not.toContain("issueCreate");
  });

  it("requires a title", async () => {
    await expect(issueCommand(["create"], teamCtx)).rejects.toThrow(/--title is required/);
    expect(mockedGql).not.toHaveBeenCalled();
  });

  it("rejects another flag in place of the title value", async () => {
    await expect(
      issueCommand(["create", "--title", "--priority", "high"], teamCtx),
    ).rejects.toThrow("--title requires a value");
    expect(mockedGql).not.toHaveBeenCalled();
  });

  it("resolves references and feeds their ids into the mutation input", async () => {
    mockedResolveUser.mockResolvedValue({ id: "u-me", displayName: "Me" });
    mockedGql.mockResolvedValue(createResponse);

    await issueCommand(["create", "--title", "New", "--assignee", "me"], teamCtx);

    expect(mockedResolveUser).toHaveBeenCalledWith("me");
    const input = (mockedGql.mock.calls[0][1] as { input: Record<string, unknown> }).input;
    expect(input.teamId).toBe(TEAM.id);
    expect(input.title).toBe("New");
    expect(input.assigneeId).toBe("u-me");
  });

  it("delegates to a resolved agent on create and echoes it", async () => {
    mockedResolveAgent.mockResolvedValue({ id: "agent-1", displayName: "Codex" });
    mockedGql.mockResolvedValue({
      issueCreate: {
        ...createResponse.issueCreate,
        issue: { ...createResponse.issueCreate.issue, delegate: { displayName: "Codex" } },
      },
    });

    const out = await issueCommand(["create", "--title", "New", "--delegate", "Codex"], teamCtx);

    expect(mockedResolveAgent).toHaveBeenCalledWith("Codex");
    const input = (mockedGql.mock.calls[0][1] as { input: Record<string, unknown> }).input;
    expect(input.delegateId).toBe("agent-1");
    expect(out).toContain("delegate: Codex");
  });

  it("collects repeated --label values into a labelIds array", async () => {
    mockedResolveLabel.mockImplementation(async (name: string) => ({ id: `lbl-${name}`, name }));
    mockedGql.mockResolvedValue(createResponse);

    await issueCommand(["create", "--title", "New", "--label", "bug", "--label", "ui"], teamCtx);

    const input = (mockedGql.mock.calls[0][1] as { input: Record<string, unknown> }).input;
    expect(input.labelIds).toEqual(["lbl-bug", "lbl-ui"]);
  });

  it("applies ambient project on create when --project is omitted", async () => {
    mockedResolveProject.mockResolvedValue({ id: "p1", name: "Ship" });
    mockedGql.mockResolvedValue(createResponse);
    const ctx: LinearContext = {
      ...teamCtx,
      project: { project: "Ship", source: "config" },
    };
    await issueCommand(["create", "--title", "New"], ctx);
    expect(mockedResolveProject).toHaveBeenCalledWith("Ship");
    const input = (mockedGql.mock.calls[0][1] as { input: Record<string, unknown> }).input;
    expect(input.projectId).toBe("p1");
  });

  it("echoes fields that were set on create", async () => {
    mockedResolveUser.mockResolvedValue({ id: "u-me", displayName: "Me" });
    mockedResolveLabel.mockImplementation(async (name: string) => ({ id: `lbl-${name}`, name }));
    mockedResolveProject.mockResolvedValue({ id: "p1", name: "Ship" });
    mockedGql
      .mockResolvedValueOnce(coreResponse()) // parent lookup
      .mockResolvedValueOnce(createResponse);

    const out = await issueCommand(
      [
        "create",
        "--title",
        "New",
        "--assignee",
        "me",
        "--label",
        "bug",
        "--project",
        "Ship",
        "--parent",
        "ENG-1",
        "--priority",
        "high",
      ],
      teamCtx,
    );

    expect(out).toContain("assignee: Me");
    expect(out).toMatch(/labels: .*bug/);
    expect(out).toContain("project: Ship");
    expect(out).toContain("parent: ENG-1");
    expect(out).toContain("priority: high");
    // Unset axes are omitted from the echo.
    expect(out).not.toContain("estimate:");
  });

  it("creates with --blocked-by and echoes the relation", async () => {
    mockedGql
      .mockResolvedValueOnce(createResponse)
      .mockResolvedValueOnce({
        issue: { relations: { nodes: [] }, inverseRelations: { nodes: [] } },
      })
      .mockResolvedValueOnce({
        issueRelationCreate: { success: true, issueRelation: { id: "rel-1" } },
      });

    const out = await issueCommand(
      ["create", "--title", "New", "--blocked-by", "ENG-1"],
      teamCtx,
    );

    expect(mockedGql.mock.calls[2][0]).toContain("issueRelationCreate");
    const input = (mockedGql.mock.calls[2][1] as { input: Record<string, unknown> }).input;
    expect(input).toMatchObject({ type: "blocks", issueId: "ENG-1", relatedIssueId: "ENG-9" });
    expect(out).toContain("blocked_by: ENG-1");
  });

  it("reads the description from a --body-file", async () => {
    await withBodyFile("multi\nline\nbody", async (file) => {
      mockedGql.mockResolvedValue(createResponse);
      await issueCommand(["create", "--title", "New", "--body-file", file], teamCtx);
      const input = (mockedGql.mock.calls[0][1] as { input: Record<string, unknown> }).input;
      expect(input.description).toBe("multi\nline\nbody");
    });
  });
});

describe("issue update", () => {
  it("errors when there is nothing to update", async () => {
    mockedGql.mockResolvedValueOnce(coreResponse());
    await expect(issueCommand(["update", "ENG-1"], teamCtx)).rejects.toThrow(/Nothing to update/);
  });

  it("does not apply ambient project on update without an explicit --project", async () => {
    mockedGql.mockResolvedValueOnce(coreResponse()).mockResolvedValueOnce(updateResponse);
    const ctx: LinearContext = {
      ...teamCtx,
      project: { project: "Ship", source: "env" },
    };
    await issueCommand(["update", "ENG-1", "--title", "Renamed"], ctx);
    // First call is core fetch; second is the mutation — ambient must not inject projectId.
    const input = (mockedGql.mock.calls[1][1] as { input: Record<string, unknown> }).input;
    expect(input.projectId).toBeUndefined();
    expect(mockedResolveProject).not.toHaveBeenCalled();
  });

  it("routes +label / -label to added and removed label ids", async () => {
    mockedResolveLabel.mockImplementation(async (name: string) => ({ id: `lbl-${name}`, name }));
    mockedGql.mockResolvedValueOnce(coreResponse()).mockResolvedValueOnce(updateResponse);

    await issueCommand(["update", "ENG-1", "--label", "+bug", "--label", "-old"], teamCtx);

    const input = (mockedGql.mock.calls[1][1] as { input: Record<string, unknown> }).input;
    expect(input.addedLabelIds).toEqual(["lbl-bug"]);
    expect(input.removedLabelIds).toEqual(["lbl-old"]);
  });

  it("finds the issue id after value-taking flags", async () => {
    mockedGql.mockResolvedValueOnce(coreResponse({ identifier: "DEF-2" })).mockResolvedValueOnce(updateResponse);

    await issueCommand(["update", "--title", "ABC-1", "DEF-2"], teamCtx);

    expect(mockedGql.mock.calls[0][1]).toEqual({ id: "DEF-2" });
    expect((mockedGql.mock.calls[1][1] as { input: Record<string, unknown> }).input.title).toBe("ABC-1");
  });

  it("clears the assignee for --assignee none", async () => {
    mockedGql.mockResolvedValueOnce(coreResponse()).mockResolvedValueOnce(updateResponse);
    await issueCommand(["update", "ENG-1", "--assignee", "none"], teamCtx);
    const input = (mockedGql.mock.calls[1][1] as { input: Record<string, unknown> }).input;
    expect(input.assigneeId).toBeNull();
  });

  it("sets the delegate to a resolved agent and echoes it", async () => {
    mockedResolveAgent.mockResolvedValue({ id: "agent-1", displayName: "Codex" });
    mockedGql.mockResolvedValueOnce(coreResponse()).mockResolvedValueOnce({
      issueUpdate: { success: true, issue: { identifier: "ENG-1", delegate: { displayName: "Codex" } } },
    });
    const out = await issueCommand(["update", "ENG-1", "--delegate", "codex"], teamCtx);
    const input = (mockedGql.mock.calls[1][1] as { input: Record<string, unknown> }).input;
    expect(input.delegateId).toBe("agent-1");
    expect(out).toContain("delegate: Codex");
    expect(out).not.toContain("assignee:");
  });

  it("clears the delegate for --delegate none", async () => {
    mockedGql.mockResolvedValueOnce(coreResponse()).mockResolvedValueOnce({
      issueUpdate: { success: true, issue: { identifier: "ENG-1", delegate: null } },
    });
    const out = await issueCommand(["update", "ENG-1", "--delegate", "none"], teamCtx);
    const input = (mockedGql.mock.calls[1][1] as { input: Record<string, unknown> }).input;
    expect(input.delegateId).toBeNull();
    expect(mockedResolveAgent).not.toHaveBeenCalled();
    expect(out).toContain("delegate: none");
  });

  it("echoes only the fields that were updated", async () => {
    mockedGql.mockResolvedValueOnce(coreResponse()).mockResolvedValueOnce({
      issueUpdate: {
        success: true,
        issue: {
          identifier: "ENG-1",
          title: "Renamed",
          url: "u",
          state: { name: "Todo", type: "unstarted" },
          assignee: null,
          labels: { nodes: [] },
          project: null,
          parent: null,
          cycle: null,
          priority: 0,
          estimate: null,
          dueDate: null,
        },
      },
    });

    const out = await issueCommand(["update", "ENG-1", "--title", "Renamed"], teamCtx);
    expect(out).toContain("title: Renamed");
    expect(out).not.toContain("assignee:");
    expect(out).not.toContain("labels:");
  });

  it("adds a blocks relation with +/- grammar and is idempotent when already present", async () => {
    mockedGql
      .mockResolvedValueOnce(coreResponse())
      .mockResolvedValueOnce({
        issue: {
          relations: {
            nodes: [{ id: "r1", type: "blocks", relatedIssue: { identifier: "ENG-2" } }],
          },
          inverseRelations: { nodes: [] },
        },
      });

    const out = await issueCommand(["update", "ENG-1", "--blocks", "+ENG-2"], teamCtx);
    expect(out).toContain("Already blocks ENG-2");
    expect(out).toContain("blocks: ENG-2");
    // No issueUpdate and no issueRelationCreate — relation already existed.
    expect(mockedGql.mock.calls.some((c) => String(c[0]).includes("issueRelationCreate"))).toBe(
      false,
    );
  });
});

describe("issue close", () => {
  it("is an idempotent no-op when already completed", async () => {
    mockedGql.mockResolvedValueOnce(coreResponse({ stateType: "completed", stateName: "Done" }));
    const result = await issueCommand(["close", "ENG-1"], teamCtx);
    expect(result).toContain("Already Done");
    expect(mockedGql).toHaveBeenCalledTimes(1);
  });

  it("targets the canceled state with --cancel", async () => {
    mockedGql.mockResolvedValueOnce(coreResponse({ stateType: "canceled", stateName: "Canceled" }));
    const result = await issueCommand(["close", "ENG-1", "--cancel"], teamCtx);
    expect(result).toContain("Already Canceled");
    expect(mockedGql).toHaveBeenCalledTimes(1);
  });

  it("resolves the completed state and updates on the normal path", async () => {
    mockedResolveState.mockResolvedValue({ id: "s-done", name: "Done", type: "completed" });
    mockedGql.mockResolvedValueOnce(coreResponse({ stateType: "started" })).mockResolvedValueOnce(updateResponse);

    await issueCommand(["close", "ENG-1"], teamCtx);

    expect(mockedResolveState).toHaveBeenCalledWith(expect.objectContaining({ key: "ENG" }), "completed");
    const input = (mockedGql.mock.calls[1][1] as { input: Record<string, unknown> }).input;
    expect(input.stateId).toBe("s-done");
  });
});

describe("issue reopen", () => {
  it("is a no-op when the issue is already open", async () => {
    mockedGql.mockResolvedValueOnce(coreResponse({ stateType: "started", stateName: "In Progress" }));
    const result = await issueCommand(["reopen", "ENG-1"], teamCtx);
    expect(result).toContain("Already open");
    expect(mockedGql).toHaveBeenCalledTimes(1);
  });
});

describe("issue comment", () => {
  it("requires a body", async () => {
    await expect(issueCommand(["comment", "ENG-1"], teamCtx)).rejects.toThrow(AxiError);
    expect(mockedGql).not.toHaveBeenCalled();
  });

  it("threads a reply via parentId", async () => {
    mockedGql
      .mockResolvedValueOnce(coreResponse())
      .mockResolvedValueOnce({
        commentCreate: { success: true, comment: { id: "c9", body: "hi", createdAt: "2026-01-01T00:00:00Z", user: { displayName: "Me" } } },
      });

    await issueCommand(["comment", "ENG-1", "--body", "hi", "--reply-to", "c1"], teamCtx);

    const input = (mockedGql.mock.calls[1][1] as { input: Record<string, unknown> }).input;
    expect(input.body).toBe("hi");
    expect(input.parentId).toBe("c1");
  });
});

describe("issue comments", () => {
  it("orders roots by creation time with replies nested and orphans appended", async () => {
    mockedGql.mockResolvedValue({
      issue: {
        identifier: "ENG-1",
        comments: {
          nodes: [
            { id: "r2", body: "root two", createdAt: "2026-01-02T00:00:00Z", user: { displayName: "B" }, parent: null },
            { id: "r1", body: "root one", createdAt: "2026-01-01T00:00:00Z", user: { displayName: "A" }, parent: null },
            { id: "reply1", body: "reply to one", createdAt: "2026-01-01T05:00:00Z", user: { displayName: "C" }, parent: { id: "r1" } },
            { id: "orphan", body: "orphan reply", createdAt: "2026-01-03T00:00:00Z", user: { displayName: "D" }, parent: { id: "gone" } },
          ],
        },
      },
    });

    const result = await issueCommand(["comments", "ENG-1"], teamCtx);
    const order = ["r1", "reply1", "r2", "orphan"].map((id) => result.indexOf(id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order.every((i) => i >= 0)).toBe(true);
  });

  it("renders an explicit empty state", async () => {
    mockedGql.mockResolvedValue({ issue: { identifier: "ENG-1", comments: { nodes: [] } } });
    const result = await issueCommand(["comments", "ENG-1"], teamCtx);
    expect(result).toContain("comments: 0 on ENG-1");
  });
});

describe("issue branch", () => {
  it("prints the bare branch name", async () => {
    mockedGql.mockResolvedValue(coreResponse({ branchName: "eng-1-fix-login" }));
    const result = await issueCommand(["branch", "ENG-1"], teamCtx);
    expect(result).toBe("eng-1-fix-login");
  });
});

describe("issue start", () => {
  it("assigns me, moves to started, and checks out the branch", async () => {
    mockedResolveUser.mockResolvedValue({ id: "me-id", displayName: "Me" });
    mockedResolveState.mockResolvedValue({ id: "s-started", name: "In Progress", type: "started" });
    mockedGql
      .mockResolvedValueOnce(coreResponse({ stateType: "unstarted", assignee: null }))
      .mockResolvedValueOnce(updateResponse);

    const result = await issueCommand(["start", "ENG-1"], teamCtx);

    const input = (mockedGql.mock.calls[1][1] as { input: Record<string, unknown> }).input;
    expect(input.assigneeId).toBe("me-id");
    expect(input.stateId).toBe("s-started");

    // A git checkout was attempted.
    const gitCalls = mockedExecFile.mock.calls.map((c) => c[1] as string[]);
    expect(gitCalls.some((args) => args.includes("checkout"))).toBe(true);
    expect(result).toContain("branch: eng-1-fix-login");
  });

  it("skips git entirely with --no-branch", async () => {
    mockedResolveUser.mockResolvedValue({ id: "me-id", displayName: "Me" });
    mockedResolveState.mockResolvedValue({ id: "s-started", name: "In Progress", type: "started" });
    mockedGql
      .mockResolvedValueOnce(coreResponse({ stateType: "unstarted", assignee: null }))
      .mockResolvedValueOnce(updateResponse);

    const result = await issueCommand(["start", "ENG-1", "--no-branch"], teamCtx);

    expect(mockedExecFile).not.toHaveBeenCalled();
    expect(result).toContain("(skipped)");
  });

  it("throws after the Linear update when Git checkout fails", async () => {
    mockedResolveUser.mockResolvedValue({ id: "me-id", displayName: "Me" });
    mockedResolveState.mockResolvedValue({ id: "s-started", name: "In Progress", type: "started" });
    mockedGql
      .mockResolvedValueOnce(coreResponse({ stateType: "unstarted", assignee: null }))
      .mockResolvedValueOnce(updateResponse);
    mockedExecFile
      .mockImplementationOnce(((_cmd: string, _args: string[], _opts: unknown, cb: unknown) => {
        (cb as (e: Error | null, out: string, err: string) => void)(null, "", "");
        return {} as never;
      }) as never)
      .mockImplementationOnce(((_cmd: string, _args: string[], _opts: unknown, cb: unknown) => {
        (cb as (e: Error | null, out: string, err: string) => void)(new Error("failed"), "", "dirty worktree");
        return {} as never;
      }) as never);

    await expect(issueCommand(["start", "ENG-1"], teamCtx)).rejects.toMatchObject({
      code: "UNKNOWN",
      message: expect.stringContaining("Issue was started"),
    });
    expect(mockedGql).toHaveBeenCalledTimes(2);
  });
});

describe("issue milestones", () => {
  const SHIP = { id: "p-ship", name: "Ship" };
  const NEXT = { id: "p-next", name: "Next" };
  const mutationResponse = {
    issueUpdate: {
      success: true,
      issue: {
        identifier: "ENG-1",
        state: { name: "Todo", type: "unstarted" },
        project: { name: "Next" },
        projectMilestone: { name: "Beta" },
      },
    },
  };
  const inputOf = (call: number) =>
    (mockedGql.mock.calls[call][1] as { input: Record<string, unknown> }).input;

  beforeEach(() => {
    mockedResolveMilestone.mockResolvedValue({ id: "ms-beta", name: "Beta" });
  });

  it("list filters by a milestone resolved within the project", async () => {
    mockedResolveProject.mockResolvedValue(SHIP);
    mockedGql.mockResolvedValue({ issues: { nodes: [], pageInfo: { hasNextPage: false } } });

    const out = await issueCommand(["list", "--project", "Ship", "--milestone", "Beta"], teamCtx);

    expect(mockedResolveMilestone).toHaveBeenCalledWith("Beta", SHIP);
    expect((mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> }).filter).toMatchObject({
      project: { id: { eq: "p-ship" } },
      projectMilestone: { id: { eq: "ms-beta" } },
    });
    expect(out).toContain("milestone: Beta");
  });

  it("list --milestone none filters to issues without a milestone", async () => {
    mockedGql.mockResolvedValue({ issues: { nodes: [], pageInfo: { hasNextPage: false } } });
    await issueCommand(["list", "--milestone", "none"], teamCtx);
    expect((mockedGql.mock.calls[0][1] as { filter: Record<string, unknown> }).filter).toMatchObject({
      projectMilestone: { null: true },
    });
  });

  it("list rejects a milestone name without a project", async () => {
    await expect(issueCommand(["list", "--milestone", "Beta"], teamCtx)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: expect.stringContaining("needs a project"),
    });
    expect(mockedGql).not.toHaveBeenCalled();
  });

  it("list exposes milestone as an extra field", async () => {
    mockedGql.mockResolvedValue({ issues: { nodes: [], pageInfo: { hasNextPage: false } } });
    await issueCommand(["list", "--fields", "milestone"], teamCtx);
    expect(mockedGql.mock.calls[0][0]).toContain("projectMilestone { name }");
  });

  it("create sets the milestone within the project and echoes it", async () => {
    mockedResolveProject.mockResolvedValue(SHIP);
    mockedGql.mockResolvedValue({
      issueCreate: {
        success: true,
        issue: {
          identifier: "ENG-9",
          title: "New",
          url: "u",
          state: { name: "Todo", type: "unstarted" },
          project: { name: "Ship" },
          projectMilestone: { name: "Beta" },
        },
      },
    });

    const out = await issueCommand(
      ["create", "--title", "New", "--project", "Ship", "--milestone", "Beta"],
      teamCtx,
    );

    expect(mockedResolveMilestone).toHaveBeenCalledWith("Beta", SHIP);
    expect(inputOf(0)).toMatchObject({ projectId: "p-ship", projectMilestoneId: "ms-beta" });
    expect(out).toContain("milestone: Beta");
  });

  it("create rejects --milestone without a project before mutating", async () => {
    await expect(
      issueCommand(["create", "--title", "New", "--milestone", "Beta"], teamCtx),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mockedGql).not.toHaveBeenCalled();
  });

  it("update resolves the milestone within the issue's current project", async () => {
    mockedGql
      .mockResolvedValueOnce(coreResponse({ project: SHIP }))
      .mockResolvedValueOnce(mutationResponse);

    const out = await issueCommand(["update", "ENG-1", "--milestone", "Beta"], teamCtx);

    expect(mockedResolveMilestone).toHaveBeenCalledWith("Beta", SHIP);
    expect(inputOf(1)).toEqual({ projectMilestoneId: "ms-beta" });
    expect(out).toContain("milestone: Beta");
    expect(out).toContain("project:");
  });

  it("update clears the milestone with --milestone none", async () => {
    mockedGql
      .mockResolvedValueOnce(coreResponse({ project: SHIP, projectMilestone: { id: "ms-old", name: "Alpha" } }))
      .mockResolvedValueOnce(mutationResponse);

    await issueCommand(["update", "ENG-1", "--milestone", "none"], teamCtx);

    expect(inputOf(1)).toEqual({ projectMilestoneId: null });
    expect(mockedResolveMilestone).not.toHaveBeenCalled();
  });

  it("update rejects --milestone for an issue with no project", async () => {
    mockedGql.mockResolvedValueOnce(coreResponse());
    await expect(issueCommand(["update", "ENG-1", "--milestone", "Beta"], teamCtx)).rejects.toMatchObject({
      message: expect.stringContaining("is not in one"),
    });
    expect(mockedGql).toHaveBeenCalledTimes(1);
  });

  it("update refuses to move an issue with a milestone without explicit direction", async () => {
    mockedResolveProject.mockResolvedValue(NEXT);
    mockedProjectMilestones.mockResolvedValue({
      project: NEXT,
      milestones: [{ id: "ms-beta", name: "Beta", targetDate: null, sortOrder: 1 }],
    });
    mockedGql.mockResolvedValueOnce(
      coreResponse({ project: SHIP, projectMilestone: { id: "ms-old", name: "Alpha" } }),
    );

    await expect(issueCommand(["update", "ENG-1", "--project", "Next"], teamCtx)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: expect.stringMatching(/milestone "Alpha" of project Ship.*Available in Next: Beta/),
    });
    // Only the core read ran — nothing was mutated.
    expect(mockedGql).toHaveBeenCalledTimes(1);
  });

  it("update moves projects with a destination milestone resolved in the new project", async () => {
    mockedResolveProject.mockResolvedValue(NEXT);
    mockedGql
      .mockResolvedValueOnce(coreResponse({ project: SHIP, projectMilestone: { id: "ms-old", name: "Alpha" } }))
      .mockResolvedValueOnce(mutationResponse);

    const out = await issueCommand(["update", "ENG-1", "--project", "Next", "--milestone", "Beta"], teamCtx);

    expect(mockedResolveMilestone).toHaveBeenCalledWith("Beta", NEXT);
    expect(inputOf(1)).toEqual({ projectId: "p-next", projectMilestoneId: "ms-beta" });
    expect(out).toContain("project: Next");
    expect(out).toContain("milestone: Beta");
  });

  it("update moves projects and clears the milestone with --milestone none", async () => {
    mockedResolveProject.mockResolvedValue(NEXT);
    mockedGql
      .mockResolvedValueOnce(coreResponse({ project: SHIP, projectMilestone: { id: "ms-old", name: "Alpha" } }))
      .mockResolvedValueOnce(mutationResponse);

    await issueCommand(["update", "ENG-1", "--project", "Next", "--milestone", "none"], teamCtx);

    expect(inputOf(1)).toEqual({ projectId: "p-next", projectMilestoneId: null });
  });

  it("update allows a project move when the issue has no milestone and echoes the milestone", async () => {
    mockedResolveProject.mockResolvedValue(NEXT);
    mockedGql
      .mockResolvedValueOnce(coreResponse({ project: SHIP }))
      .mockResolvedValueOnce({
        issueUpdate: {
          success: true,
          issue: { identifier: "ENG-1", project: { name: "Next" }, projectMilestone: null },
        },
      });

    const out = await issueCommand(["update", "ENG-1", "--project", "Next"], teamCtx);

    expect(inputOf(1)).toEqual({ projectId: "p-next" });
    expect(out).toContain("milestone: none");
  });

  it("view shows the issue's milestone", async () => {
    mockedGql.mockResolvedValue({
      issue: {
        identifier: "ENG-1",
        title: "Fix login",
        description: "",
        url: "u",
        branchName: "b",
        state: { name: "Todo", type: "unstarted" },
        assignee: null,
        team: { key: "ENG" },
        project: { name: "Ship" },
        projectMilestone: { name: "Beta" },
        cycle: null,
        labels: { nodes: [] },
        parent: null,
        children: { nodes: [] },
        relations: { nodes: [] },
        inverseRelations: { nodes: [] },
        comments: { nodes: [] },
        attachments: { nodes: [] },
        priority: 0,
        estimate: null,
        dueDate: null,
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
    });

    const out = await issueCommand(["view", "ENG-1"], teamCtx);
    expect(mockedGql.mock.calls[0][0]).toContain("projectMilestone { name }");
    expect(out).toContain("milestone: Beta");
  });
});
