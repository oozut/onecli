import { describe, expect, it } from "vitest";
import type { ServiceRule } from "@/lib/api/v2-service-rules";
import {
  conditionsText,
  filterServiceRules,
  identitiesText,
  isFiltering,
  levelBody,
  levelOf,
  NO_RULE_FILTER,
  scopeText,
  targetsText,
} from "./service-rules-words";

const rule = (over: Partial<ServiceRule> = {}): ServiceRule => ({
  id: "r1",
  name: "Ask issues",
  description: null,
  source: "custom",
  enabled: true,
  action: "allow",
  requireApproval: true,
  rateLimit: null,
  rateLimitWindow: null,
  conditions: null,
  identities: [],
  targets: [
    {
      kind: "network",
      label: "api.github.com/repos/*/issues",
      hostPattern: "api.github.com",
      pathPattern: "/repos/*/issues",
      method: null,
    },
  ],
  ...over,
});

describe("service rule words", () => {
  it("reads a rule's level the gateway's way", () => {
    expect(levelOf({ action: "allow", requireApproval: false })).toBe("allow");
    expect(levelOf({ action: "allow", requireApproval: true })).toBe("ask");
    expect(levelOf({ action: "block", requireApproval: false })).toBe("never");
  });

  it("sends only the level, leaving a stored limit untouched", () => {
    expect(levelBody("never")).toEqual({
      action: "block",
      requireApproval: false,
    });
    expect(levelBody("ask")).toEqual({
      action: "allow",
      requireApproval: true,
    });
    expect(levelBody("allow")).toEqual({
      action: "allow",
      requireApproval: false,
    });
  });

  it("writes the targets that matched", () => {
    expect(targetsText(rule())).toBe("api.github.com/repos/*/issues");
  });
});

describe("filterServiceRules", () => {
  const allow = rule({
    id: "r1",
    name: "Allow issues",
    action: "allow",
    requireApproval: false,
  });
  const ask = rule({ id: "r2", name: "Ask issues" });
  const refuse = rule({
    id: "r3",
    name: "Refuse pulls",
    action: "block",
    requireApproval: false,
    targets: [
      {
        kind: "network",
        label: "api.github.com/repos/*/pulls",
        hostPattern: "api.github.com",
        pathPattern: "/repos/*/pulls",
        method: null,
      },
    ],
  });
  const rules = [allow, ask, refuse];

  it("keeps every rule with no filter", () => {
    expect(filterServiceRules(rules, NO_RULE_FILTER)).toEqual(rules);
    expect(isFiltering(NO_RULE_FILTER)).toBe(false);
  });

  it("finds a rule by its name or its target", () => {
    expect(
      filterServiceRules(rules, { query: "refuse", level: null }).map(
        (one) => one.name,
      ),
    ).toEqual(["Refuse pulls"]);
    expect(
      filterServiceRules(rules, { query: "pulls", level: null }).map(
        (one) => one.name,
      ),
    ).toEqual(["Refuse pulls"]);
  });

  it("matches every word of the query", () => {
    expect(
      filterServiceRules(rules, { query: "ask issues", level: null }).map(
        (one) => one.name,
      ),
    ).toEqual(["Ask issues"]);
    expect(
      filterServiceRules(rules, { query: "ask pulls", level: null }),
    ).toEqual([]);
  });

  it("describes body conditions, access limits and people/group scope", () => {
    const conditional = rule({
      conditions: [
        { target: "body", operator: "contains", text: "urgent" },
        { target: "body", operator: "contains", text: "x", key: "kind" },
      ],
      identities: [
        { type: "user", id: "u1" },
        { type: "group", id: "g1" },
        { type: "group", id: "g2" },
      ],
    });
    expect(conditionsText(conditional)).toBe(
      'When the body contains "urgent" and body.kind contains "x"',
    );
    expect(identitiesText(conditional)).toBe("For 1 person and 2 groups");
    expect(scopeText(conditional)).toBe(
      'When the body contains "urgent" and body.kind contains "x" · For 1 person and 2 groups',
    );
    expect(
      conditionsText(
        rule({ conditions: { repositories: ["acme/widgets", "acme/api"] } }),
      ),
    ).toBe("Access limit: repositories (2)");
    expect(scopeText(rule())).toBeNull();
  });

  it("matches a rule by its condition text or a named identity", () => {
    const conditional = rule({
      id: "r9",
      conditions: [{ target: "body", operator: "contains", text: "urgent" }],
      identities: [{ type: "user", id: "user-42" }],
    });
    expect(
      filterServiceRules([conditional], { query: "urgent", level: null }),
    ).toHaveLength(1);
    expect(
      filterServiceRules([conditional], { query: "user-42", level: null }),
    ).toHaveLength(1);
  });

  it("narrows by level alone or with a query", () => {
    expect(
      filterServiceRules(rules, { query: "", level: "allow" }).map(
        (one) => one.name,
      ),
    ).toEqual(["Allow issues"]);
    expect(
      filterServiceRules(rules, { query: "issues", level: "ask" }).map(
        (one) => one.name,
      ),
    ).toEqual(["Ask issues"]);
    expect(isFiltering({ query: "", level: "ask" })).toBe(true);
  });
});
