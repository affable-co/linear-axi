import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("../../src/linear.js", () => ({
  gqlQuery: vi.fn(),
  gqlRaw: vi.fn(),
}));

import { gqlQuery } from "../../src/linear.js";
import { AxiError } from "../../src/errors.js";
import { checkboxCommand, CHECKBOX_HELP } from "../../src/commands/checkbox.js";

const mockedGql = vi.mocked(gqlQuery);

const ISSUE_UUID = "11111111-1111-4111-8111-111111111111";
const COMMENT_UUID = "22222222-2222-4222-8222-222222222222";
const BODY = "Context\n\n## AC\n- [ ] Write tests\n- [x] Update docs\n  - [ ] Write changelog\n";

function issueResponse(description: string | null = BODY) {
  return { issue: { id: ISSUE_UUID, identifier: "ABC-1", description } };
}

function commentResponse(body = BODY, isMe = true) {
  return {
    comment: { id: COMMENT_UUID, body, user: { displayName: isMe ? "Me" : "Ada", isMe }, issue: { identifier: "ABC-1" } },
  };
}

function lastInput(): Record<string, unknown> {
  const call = mockedGql.mock.calls[mockedGql.mock.calls.length - 1];
  return (call[1] as { input: Record<string, unknown> }).input;
}

describe("checkboxCommand", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("returns help for --help and no args", async () => {
    expect(await checkboxCommand(["--help"])).toBe(CHECKBOX_HELP);
    expect(await checkboxCommand([])).toBe(CHECKBOX_HELP);
  });

  it("renders an error for unknown subcommands", async () => {
    expect(await checkboxCommand(["toggle", "ABC-1"])).toContain("Unknown checkbox subcommand: toggle");
  });

  describe("list", () => {
    it("lists checkboxes of an issue description with index, state, depth, and text", async () => {
      mockedGql.mockResolvedValueOnce(issueResponse() as never);
      const out = await checkboxCommand(["list", "abc-1"]);
      expect(mockedGql.mock.calls[0][1]).toEqual({ id: "ABC-1" });
      expect(out).toContain("id: ABC-1");
      expect(out).toContain("type: issue");
      expect(out).toContain("count: 3");
      expect(out).toContain("checkboxes[3]{index,checked,depth,text}:");
      expect(out).toContain("1,no,0,Write tests");
      expect(out).toContain("2,yes,0,Update docs");
      expect(out).toContain("3,no,1,Write changelog");
      expect(out).toContain("checkbox check ABC-1 --index <n>");
    });

    it("reports an explicit empty state", async () => {
      mockedGql.mockResolvedValueOnce(issueResponse(null) as never);
      const out = await checkboxCommand(["list", "ABC-1"]);
      expect(out).toContain("checkboxes: 0 found in ABC-1 description");
      expect(out).not.toContain("help[");
    });

    it("resolves a UUID to a comment first", async () => {
      mockedGql.mockResolvedValueOnce(commentResponse() as never);
      const out = await checkboxCommand(["list", COMMENT_UUID]);
      expect(String(mockedGql.mock.calls[0][0])).toContain("comment(id: $id)");
      expect(out).toContain("type: comment");
      expect(out).toContain("issue: ABC-1");
      expect(out).toContain("count: 3");
    });

    it("falls back to an issue when a UUID is not a comment", async () => {
      mockedGql
        .mockRejectedValueOnce(new AxiError("Entity not found: Comment", "NOT_FOUND"))
        .mockResolvedValueOnce(issueResponse() as never);
      const out = await checkboxCommand(["list", ISSUE_UUID]);
      expect(mockedGql.mock.calls[1][1]).toEqual({ id: ISSUE_UUID });
      expect(out).toContain("id: ABC-1");
      expect(out).toContain("type: issue");
    });

    it("fails with NOT_FOUND when a UUID matches neither", async () => {
      mockedGql
        .mockRejectedValueOnce(new AxiError("Entity not found: Comment", "NOT_FOUND"))
        .mockRejectedValueOnce(new AxiError("Entity not found: Issue", "NOT_FOUND"));
      await expect(checkboxCommand(["list", ISSUE_UUID])).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("requires a target and rejects unknown flags", async () => {
      await expect(checkboxCommand(["list"])).rejects.toThrow(/Missing issue or comment id/);
      await expect(checkboxCommand(["list", "ABC-1", "--index", "1"])).rejects.toThrow(/Unknown flag --index/);
      expect(mockedGql).not.toHaveBeenCalled();
    });
  });

  describe("check / uncheck", () => {
    it("checks several items in one issue description write", async () => {
      mockedGql
        .mockResolvedValueOnce(issueResponse() as never)
        .mockResolvedValueOnce(issueResponse() as never)
        .mockResolvedValueOnce({ issueUpdate: { success: true } } as never);

      const out = await checkboxCommand(["check", "ABC-1", "--index", "1", "--match", "CHANGELOG"]);

      expect(mockedGql).toHaveBeenCalledTimes(3);
      expect(String(mockedGql.mock.calls[2][0])).toContain("issueUpdate");
      expect(mockedGql.mock.calls[2][1]).toMatchObject({ id: ISSUE_UUID });
      expect(lastInput()).toEqual({
        description: "Context\n\n## AC\n- [x] Write tests\n- [x] Update docs\n  - [x] Write changelog\n",
      });
      expect(out).toContain("changed: 2");
      expect(out).toContain("checkboxes[2]{index,checked,changed,text}:");
      expect(out).toContain("1,yes,yes,Write tests");
      expect(out).toContain("3,yes,yes,Write changelog");
      expect(out).toContain("checkbox list ABC-1");
    });

    it("only reports items that actually changed as changed", async () => {
      mockedGql
        .mockResolvedValueOnce(issueResponse() as never)
        .mockResolvedValueOnce(issueResponse() as never)
        .mockResolvedValueOnce({ issueUpdate: { success: true } } as never);
      const out = await checkboxCommand(["check", "ABC-1", "--index", "1", "--index", "2"]);
      expect(out).toContain("changed: 1");
      expect(out).toContain("1,yes,yes,Write tests");
      expect(out).toContain("2,yes,no,Update docs");
    });

    it("unchecks by text match", async () => {
      mockedGql
        .mockResolvedValueOnce(issueResponse() as never)
        .mockResolvedValueOnce(issueResponse() as never)
        .mockResolvedValueOnce({ issueUpdate: { success: true } } as never);
      await checkboxCommand(["uncheck", "ABC-1", "--match=docs"]);
      expect(lastInput()).toEqual({ description: BODY.replace("- [x] Update docs", "- [ ] Update docs") });
    });

    it("is a no-op when every selected item is already in the requested state", async () => {
      mockedGql.mockResolvedValueOnce(issueResponse() as never);
      const out = await checkboxCommand(["check", "ABC-1", "--match", "docs"]);
      expect(mockedGql).toHaveBeenCalledTimes(1);
      expect(out).toContain("message: Already checked");
      expect(out).toContain("2,yes,no,Update docs");

      mockedGql.mockResolvedValueOnce(issueResponse() as never);
      const out2 = await checkboxCommand(["uncheck", "ABC-1", "--index", "1"]);
      expect(out2).toContain("message: Already unchecked");
    });

    it("fails on an ambiguous match without writing", async () => {
      mockedGql.mockResolvedValueOnce(issueResponse() as never);
      await expect(checkboxCommand(["check", "ABC-1", "--match", "write"])).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        message: expect.stringContaining("Ambiguous --match write: 2 checkboxes match"),
      });
      expect(mockedGql).toHaveBeenCalledTimes(1);
    });

    it("fails on zero matches and out-of-range indexes without writing", async () => {
      mockedGql.mockResolvedValueOnce(issueResponse() as never);
      await expect(checkboxCommand(["check", "ABC-1", "--match", "deploy"])).rejects.toThrow(
        /No checkbox matches: deploy\. Available: 1\. \[ \] Write tests/,
      );
      mockedGql.mockResolvedValueOnce(issueResponse() as never);
      await expect(checkboxCommand(["check", "ABC-1", "--index", "9"])).rejects.toThrow(/use 1-3/);
      expect(mockedGql).toHaveBeenCalledTimes(2);
    });

    it("requires a selector before any API call", async () => {
      await expect(checkboxCommand(["check", "ABC-1"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      expect(mockedGql).not.toHaveBeenCalled();
    });

    it("refuses to overwrite a body that changed since it was read", async () => {
      mockedGql
        .mockResolvedValueOnce(issueResponse() as never)
        .mockResolvedValueOnce(issueResponse(BODY + "- [ ] New item\n") as never);
      await expect(checkboxCommand(["check", "ABC-1", "--index", "1"])).rejects.toThrow(
        /changed while updating checkboxes; nothing was written/,
      );
      expect(mockedGql).toHaveBeenCalledTimes(2);
    });

    it("updates the caller's own comment with commentUpdate", async () => {
      mockedGql
        .mockResolvedValueOnce(commentResponse() as never)
        .mockResolvedValueOnce(commentResponse() as never)
        .mockResolvedValueOnce({ commentUpdate: { success: true } } as never);
      const out = await checkboxCommand(["check", COMMENT_UUID, "--index", "3"]);
      expect(String(mockedGql.mock.calls[2][0])).toContain("commentUpdate");
      expect(mockedGql.mock.calls[2][1]).toMatchObject({ id: COMMENT_UUID });
      expect(lastInput()).toEqual({ body: BODY.replace("- [ ] Write changelog", "- [x] Write changelog") });
      expect(out).toContain("type: comment");
      expect(out).toContain("changed: 1");
    });

    it("refuses to edit someone else's comment with FORBIDDEN", async () => {
      mockedGql.mockResolvedValueOnce(commentResponse(BODY, false) as never);
      await expect(checkboxCommand(["check", COMMENT_UUID, "--index", "1"])).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringContaining("written by Ada"),
      });
      expect(mockedGql).toHaveBeenCalledTimes(1);
    });

    it("rejects unknown flags", async () => {
      await expect(checkboxCommand(["check", "ABC-1", "--all"])).rejects.toThrow(/Unknown flag --all/);
    });
  });
});
