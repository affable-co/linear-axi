import { describe, it, expect } from "vitest";
import { parseCheckboxes, selectCheckboxes, setCheckboxes } from "../src/checkbox.js";

const LIST = "linear-axi checkbox list ABC-1";

describe("parseCheckboxes", () => {
  it("returns an empty list for empty or checkbox-free bodies", () => {
    expect(parseCheckboxes(null)).toEqual([]);
    expect(parseCheckboxes("")).toEqual([]);
    expect(parseCheckboxes("Just text\n- plain bullet")).toEqual([]);
  });

  it("finds bullet, ordered, and [X] items in document order", () => {
    const body = ["## AC", "- [ ] one", "* [x] two", "+ [X] three", "1. [ ] four", "2) [x] five"].join("\n");
    const items = parseCheckboxes(body);
    expect(items.map((i) => [i.index, i.checked, i.text])).toEqual([
      [1, false, "one"],
      [2, true, "two"],
      [3, true, "three"],
      [4, false, "four"],
      [5, true, "five"],
    ]);
  });

  it("computes nesting depth from indentation", () => {
    const body = ["- [ ] parent", "  - [ ] child", "    - [x] grandchild", "  - [ ] sibling", "- [ ] top"].join("\n");
    expect(parseCheckboxes(body).map((i) => i.depth)).toEqual([0, 1, 2, 1, 0]);
  });

  it("counts nesting under plain bullets", () => {
    const body = ["- Group", "  - [ ] nested"].join("\n");
    expect(parseCheckboxes(body)).toMatchObject([{ index: 1, depth: 1, text: "nested" }]);
  });

  it("ignores checkbox-looking lines inside fenced code blocks", () => {
    const body = ["- [ ] real", "```md", "- [ ] fake", "```", "~~~~", "- [x] also fake", "```", "~~~~", "- [x] real too"].join("\n");
    expect(parseCheckboxes(body).map((i) => i.text)).toEqual(["real", "real too"]);
  });

  it("requires a space or end of line after the marker", () => {
    expect(parseCheckboxes("- [x]done\n- [ ]\n- [link](url)")).toMatchObject([{ index: 1, text: "" }]);
  });

  it("handles CRLF line endings", () => {
    const items = parseCheckboxes("- [ ] a\r\n- [x] b\r\n");
    expect(items.map((i) => [i.checked, i.text])).toEqual([
      [false, "a"],
      [true, "b"],
    ]);
  });
});

describe("setCheckboxes", () => {
  it("flips only the selected markers and preserves everything else", () => {
    const body = "Intro\r\n\r\n- [ ] a\r\n  - [X] b\r\n1. [ ] c  \r\n```\r\n- [ ] code\r\n```\r\n";
    const items = parseCheckboxes(body);
    const checked = setCheckboxes(body, [items[0], items[2]], true);
    expect(checked).toBe("Intro\r\n\r\n- [x] a\r\n  - [X] b\r\n1. [x] c  \r\n```\r\n- [ ] code\r\n```\r\n");
    const unchecked = setCheckboxes(body, [items[1]], false);
    expect(unchecked).toBe(body.replace("[X]", "[ ]"));
  });

  it("leaves items already in the requested state untouched", () => {
    const body = "- [X] a";
    expect(setCheckboxes(body, parseCheckboxes(body), true)).toBe(body);
  });
});

describe("selectCheckboxes", () => {
  const items = parseCheckboxes("- [ ] Write tests\n- [x] Update docs\n- [ ] Write changelog");

  it("selects by 1-based index and by case-insensitive substring, deduplicated in order", () => {
    const selected = selectCheckboxes(items, { indexes: ["3", "1"], matches: ["UPDATE", "tests"] }, LIST);
    expect(selected.map((i) => i.index)).toEqual([1, 2, 3]);
  });

  it("requires at least one selector", () => {
    expect(() => selectCheckboxes(items, { indexes: [], matches: [] }, LIST)).toThrow(/--index <n> or --match/);
  });

  it("rejects out-of-range or non-numeric indexes with available items inlined", () => {
    for (const bad of ["0", "4", "-1", "two", "1.5"]) {
      expect(() => selectCheckboxes(items, { indexes: [bad], matches: [] }, LIST)).toThrow(
        /Invalid --index .*use 1-3\. Available: 1\. \[ \] Write tests; 2\. \[x\] Update docs/,
      );
    }
  });

  it("fails on zero matches with available items inlined and no embedded quotes", () => {
    expect(() => selectCheckboxes(items, { indexes: [], matches: ["deploy"] }, LIST)).not.toThrow(/"/);
    expect(() => selectCheckboxes(items, { indexes: [], matches: ["deploy"] }, LIST)).toThrow(
      /No checkbox matches: deploy\. Available: 1\. \[ \] Write tests/,
    );
  });

  it("fails on ambiguous matches listing the candidates", () => {
    try {
      selectCheckboxes(items, { indexes: [], matches: ["write"] }, LIST);
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(String((error as Error).message)).toBe(
        "Ambiguous --match write: 2 checkboxes match (1. [ ] Write tests; 3. [ ] Write changelog)",
      );
      expect(String((error as Error).message)).not.toContain('"');
    }
  });

  it("explains when there are no checkboxes at all", () => {
    expect(() => selectCheckboxes([], { indexes: ["1"], matches: [] }, LIST)).toThrow(/there are no checkboxes/);
  });
});
