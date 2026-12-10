import { describe, expect, it } from "vitest";
import { parseRecents, pushRecent, type RecentItem } from "@/lib/recents";

const item = (id: string): RecentItem => ({
  kind: "product",
  id,
  title: `P-${id}`,
  href: "/inventory",
});

describe("pushRecent", () => {
  it("dedupes by kind+id, newest first, caps at 5", () => {
    let list: RecentItem[] = [];
    for (const id of ["a", "b", "c", "d", "e", "f"]) list = pushRecent(list, item(id));
    expect(list.map((r) => r.id)).toEqual(["f", "e", "d", "c", "b"]);
    list = pushRecent(list, item("d"));
    expect(list.map((r) => r.id)).toEqual(["d", "f", "e", "c", "b"]);
  });
});

describe("parseRecents", () => {
  it("returns [] for null/garbage/non-array", () => {
    expect(parseRecents(null)).toEqual([]);
    expect(parseRecents("not json")).toEqual([]);
    expect(parseRecents("{}")).toEqual([]);
  });
  it("filters invalid rows and caps", () => {
    const raw = JSON.stringify([
      item("x"),
      { kind: "bogus", id: "y", title: "t", href: "/x" },
      { kind: "product", id: 3, title: "t", href: "/x" },
      null,
    ]);
    expect(parseRecents(raw)).toEqual([item("x")]);
  });
});
