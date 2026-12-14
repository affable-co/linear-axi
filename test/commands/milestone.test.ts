import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("../../src/linear.js", () => ({
  gqlQuery: vi.fn(),
}));

vi.mock("../../src/resolve.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/resolve.js")>();
  return {
    ...actual,
    resolveProject: vi.fn(),
    resolveMilestone: vi.fn(),
    projectMilestones: vi.fn(),
  };
});

import { gqlQuery } from "../../src/linear.js";
import { resolveProject, resolveMilestone, projectMilestones } from "../../src/resolve.js";
import { milestoneCommand, MILESTONE_HELP } from "../../src/commands/milestone.js";
import type { LinearContext } from "../../src/context.js";

const mockedGql = vi.mocked(gqlQuery);
const mockedResolveProject = vi.mocked(resolveProject);
const mockedResolveMilestone = vi.mocked(resolveMilestone);
const mockedProjectMilestones = vi.mocked(projectMilestones);

const PROJECT = { id: "proj-1", name: "Q3 Launch" };
const MS_UUID = "12345678-1234-1234-1234-1234567890ab";

describe("milestoneCommand", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockedResolveProject.mockResolvedValue(PROJECT);
    mockedResolveMilestone.mockResolvedValue({ id: "ms-1", name: "Beta" });
  });

  describe("router", () => {
    it("returns help for --help and no subcommand", async () => {
      expect(await milestoneCommand(["--help"])).toBe(MILESTONE_HELP);
      expect(await milestoneCommand([])).toBe(MILESTONE_HELP);
    });

    it("errors on an unknown subcommand", async () => {
      expect(await milestoneCommand(["frobnicate"])).toContain("Unknown milestone subcommand: frobnicate");
    });
  });

  describe("list", () => {
    it("lists a project's milestones in sort order with status, progress, and target", async () => {
      mockedGql.mockResolvedValue({
        project: {
          name: "Q3 Launch",
          projectMilestones: {
            nodes: [
              { name: "GA", status: "unstarted", progress: 0, targetDate: null, sortOrder: 2 },
              { name: "Beta", status: "next", progress: 0.5, targetDate: "2026-08-15", sortOrder: 1 },
            ],
            pageInfo: { hasNextPage: false },
          },
        },
      });

      const out = await milestoneCommand(["list", "--project", "Q3 Launch"]);

      expect(mockedResolveProject).toHaveBeenCalledWith("Q3 Launch");
      expect(out).toContain("count: 2");
      expect(out).toContain("scope: project Q3 Launch");
      expect(out.indexOf("Beta")).toBeLessThan(out.indexOf("GA"));
      expect(out).toContain("50%");
      expect(out).toContain("2026-08-15");
      expect(out).toContain("--milestone <name>");
    });

    it("says explicitly when the project has no milestones", async () => {
      mockedGql.mockResolvedValue({
        project: { name: "Q3 Launch", projectMilestones: { nodes: [], pageInfo: { hasNextPage: false } } },
      });

      const out = await milestoneCommand(["list", "--project", "Q3 Launch"]);

      expect(out).toContain("milestones: 0 found in project Q3 Launch");
      expect(out).toContain("milestone create --project 'Q3 Launch'");
    });

    it("uses the ambient project when --project is omitted", async () => {
      mockedGql.mockResolvedValue({
        project: { name: "Q3 Launch", projectMilestones: { nodes: [], pageInfo: { hasNextPage: false } } },
      });
      const ctx: LinearContext = { project: { project: "Q3 Launch", source: "env" } };

      await milestoneCommand(["list"], ctx);

      expect(mockedResolveProject).toHaveBeenCalledWith("Q3 Launch");
    });

    it("requires a project before querying", async () => {
      await expect(milestoneCommand(["list"])).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        message: expect.stringContaining("needs a project"),
      });
      expect(mockedGql).not.toHaveBeenCalled();
    });

    it("adds requested extra fields to the selection", async () => {
      mockedGql.mockResolvedValue({
        project: { name: "P", projectMilestones: { nodes: [], pageInfo: { hasNextPage: false } } },
      });
      await milestoneCommand(["list", "--project", "P", "--fields", "id,updated"]);
      const [query] = mockedGql.mock.calls[0];
      expect(query).toMatch(/nodes \{[^}]*\bid\b/);
      expect(query).toContain("updatedAt");
    });
  });

  describe("view", () => {
    const viewResponse = {
      projectMilestone: {
        id: "ms-1",
        name: "Beta",
        description: "Private beta",
        targetDate: "2026-08-15",
        status: "next",
        progress: 0.25,
        updatedAt: "2026-07-01T00:00:00.000Z",
        project: { name: "Q3 Launch" },
        issues: {
          nodes: [{ state: { type: "completed" } }, { state: { type: "started" } }],
          pageInfo: { hasNextPage: false },
        },
      },
    };

    it("resolves a name within the project and renders aggregates", async () => {
      mockedGql.mockResolvedValue(viewResponse);

      const out = await milestoneCommand(["view", "--full", "Beta", "--project", "Q3 Launch"]);

      expect(mockedResolveMilestone).toHaveBeenCalledWith("Beta", PROJECT);
      expect(mockedGql.mock.calls[0][1]).toEqual({ id: "ms-1" });
      expect(out).toContain("project: Q3 Launch");
      expect(out).toContain("25%");
      expect(out).toContain("issues: 2");
      expect(out).toContain("completed: 1");
      expect(out).toContain("issue list --project 'Q3 Launch' --milestone Beta");
    });

    it("accepts a UUID without a project", async () => {
      mockedGql.mockResolvedValue(viewResponse);
      await milestoneCommand(["view", MS_UUID]);
      expect(mockedResolveProject).not.toHaveBeenCalled();
      expect(mockedGql.mock.calls[0][1]).toEqual({ id: MS_UUID });
    });
  });

  describe("create", () => {
    it("creates the milestone in the resolved project", async () => {
      mockedProjectMilestones.mockResolvedValue({ project: PROJECT, milestones: [] });
      mockedGql.mockResolvedValue({
        projectMilestoneCreate: {
          success: true,
          projectMilestone: { id: "ms-9", name: "Beta", targetDate: "2026-08-15", project: { name: "Q3 Launch" } },
        },
      });

      const out = await milestoneCommand([
        "create",
        "--project",
        "Q3 Launch",
        "--name",
        "Beta",
        "--target",
        "2026-08-15",
        "--body",
        "Private beta",
      ]);

      const [query, vars] = mockedGql.mock.calls[0];
      expect(query).toContain("projectMilestoneCreate(input: $input)");
      expect(vars).toEqual({
        input: { projectId: "proj-1", name: "Beta", description: "Private beta", targetDate: "2026-08-15" },
      });
      expect(out).toContain("project: Q3 Launch");
      expect(out).toContain("target: 2026-08-15");
    });

    it("is a no-op when a milestone with the same name exists", async () => {
      mockedProjectMilestones.mockResolvedValue({
        project: PROJECT,
        milestones: [{ id: "ms-1", name: "Beta", targetDate: null, sortOrder: 1 }],
      });

      const out = await milestoneCommand(["create", "--project", "Q3 Launch", "--name", "beta"]);

      expect(mockedGql).not.toHaveBeenCalled();
      expect(out).toContain("Already exists in project Q3 Launch (no-op)");
    });

    it("validates --target before resolving or mutating", async () => {
      await expect(
        milestoneCommand(["create", "--project", "P", "--name", "Beta", "--target", "08/15/2026"]),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      expect(mockedResolveProject).not.toHaveBeenCalled();
    });

    it("requires --name", async () => {
      await expect(milestoneCommand(["create", "--project", "P"])).rejects.toMatchObject({
        message: expect.stringContaining("--name is required"),
      });
    });
  });

  describe("update", () => {
    it("sends only the requested fields and clears the target with none", async () => {
      mockedGql.mockResolvedValue({
        projectMilestoneUpdate: {
          success: true,
          projectMilestone: { id: "ms-1", name: "Beta", targetDate: null, project: { name: "Q3 Launch" } },
        },
      });

      const out = await milestoneCommand(["update", "Beta", "--project", "Q3 Launch", "--target", "none"]);

      const [query, vars] = mockedGql.mock.calls[0];
      expect(query).toContain("projectMilestoneUpdate(id: $id, input: $input)");
      expect(vars).toEqual({ id: "ms-1", input: { targetDate: null } });
      expect(out).toContain("target: none");
      expect(out).not.toContain("description:");
    });

    it("errors without field flags and does not resolve or mutate", async () => {
      await expect(milestoneCommand(["update", "Beta", "--project", "P"])).rejects.toMatchObject({
        message: expect.stringContaining("Nothing to update"),
      });
      expect(mockedResolveMilestone).not.toHaveBeenCalled();
      expect(mockedGql).not.toHaveBeenCalled();
    });

    it("surfaces an ambiguous milestone without mutating", async () => {
      mockedResolveMilestone.mockRejectedValue(
        Object.assign(new Error('Ambiguous milestone "Beta"'), { code: "VALIDATION_ERROR" }),
      );
      await expect(
        milestoneCommand(["update", "Beta", "--project", "P", "--name", "Beta 2"]),
      ).rejects.toThrow(/Ambiguous milestone/);
      expect(mockedGql).not.toHaveBeenCalled();
    });
  });
});
