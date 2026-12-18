import { describe, expect, it } from "vitest";
import type { OrgRule } from "@/lib/api/v2-org-rules";
import { filterRules, isFilteringRules, NO_RULE_FILTER } from "./rule-filter";

const rule = (over: Partial<OrgRule>): OrgRule => ({
  id: "r1",
  priority: 1,
  enabled: true,
  source: "custom",
  name: "Ask issues",
  description: null,
  action: "allow",
  rateLimit: null,
  rateLimitWindow: null,
  requireApproval: true,
  conditions: null,
  identities: [],
  targets: [
    {
      kind: "network",
      hostPattern: "api.github.com",
      pathPattern: "/repos/*/issues",
      method: null,
    },
  ],
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

const vaultNames = new Map([["v1", "Production"]]);

const rules = [
  rule({ id: "r1", name: "Allow issues", requireApproval: false }),
  rule({ id: "r2", name: "Ask issues" }),
  rule({
    id: "r3",
    name: "Refuse pulls",
    action: "block",
    requireApproval: false,
    identities: [{ type: "vault", id: "v1" }],
    targets: [
      {
        kind: "network",
        hostPattern: "api.github.com",
        pathPattern: "/repos/*/pulls",
        method: null,
      },
    ],
  }),
];

describe("filterRules", () => {
  it("keeps every rule with no filter", () => {
    expect(filterRules(rules, NO_RULE_FILTER, vaultNames)).toEqual(rules);
    expect(isFilteringRules(NO_RULE_FILTER)).toBe(false);
  });

  it("finds a rule by its name, target or vault", () => {
    expect(
      filterRules(rules, { query: "pulls", does: null }, vaultNames).map(
        (one) => one.name,
      ),
    ).toEqual(["Refuse pulls"]);
    expect(
      filterRules(rules, { query: "production", does: null }, vaultNames).map(
        (one) => one.name,
      ),
    ).toEqual(["Refuse pulls"]);
    expect(
      filterRules(rules, { query: "github", does: null }, vaultNames),
    ).toHaveLength(3);
  });

  it("matches every word, and a level's own words", () => {
    expect(
      filterRules(rules, { query: "ask issues", does: null }, vaultNames).map(
        (one) => one.name,
      ),
    ).toEqual(["Ask issues"]);
    expect(
      filterRules(rules, { query: "ask first", does: null }, vaultNames).map(
        (one) => one.name,
      ),
    ).toEqual(["Ask issues"]);
    expect(
      filterRules(rules, { query: "refuse", does: null }, vaultNames).map(
        (one) => one.name,
      ),
    ).toEqual(["Refuse pulls"]);
  });

  it("narrows by level, alone or with a query", () => {
    expect(
      filterRules(rules, { query: "", does: "allow" }, vaultNames).map(
        (one) => one.name,
      ),
    ).toEqual(["Allow issues"]);
    expect(
      filterRules(rules, { query: "issues", does: "never" }, vaultNames),
    ).toEqual([]);
    expect(isFilteringRules({ query: "", does: "never" })).toBe(true);
  });
});
