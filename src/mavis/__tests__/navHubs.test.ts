import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HUBS, hubOf, hubTarget, visiblePages } from "../../lib/navHubs";

const routes = [...readFileSync("src/App.tsx", "utf8").matchAll(/path="([^"]+)"/g)].map((m) => m[1]);
const pages = HUBS.flatMap((h) => h.pages.map((p) => p.to));

describe("hubs", () => {
  it("holds every routed page exactly once", () => {
    const notPages = ["*", "/index", "/demo", "/wpcom-callback", "/.lovable/oauth/consent"];
    expect(new Set(pages).size).toBe(pages.length);
    expect([...pages].sort()).toEqual([...new Set(routes.filter((r) => !notPages.includes(r)))].sort());
  });

  it("hides tabs but never the page you are on, and reopens the last tab", () => {
    const quests = hubOf("/gates")!;
    expect(visiblePages(quests, ["/gates", "/tower"], "/gates").map((p) => p.to)).toContain("/gates");
    expect(visiblePages(quests, ["/tower"], "/quests").map((p) => p.to)).not.toContain("/tower");
    expect(hubTarget(quests, [], "/goals")).toBe("/goals");
    expect(hubTarget(quests, ["/quests"], "/quests")).toBe("/gates");
  });
});
