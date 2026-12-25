import { describe, expect, it } from "vitest";
import type { LearnedPath } from "@/lib/api/v2-learning";
import {
  capLearnedPathGroups,
  learnedPathGroups,
  matchingLearnedPaths,
  matchesLearnedPathStatus,
} from "./learned-path-groups";

const path = (
  over: Partial<LearnedPath> & { host: string; pathPattern: string },
): LearnedPath => ({
  key: `${over.host} ${over.pathPattern}`,
  methods: ["GET"],
  requests: 1,
  distinctPaths: 1,
  examplePath: over.pathPattern,
  vaultIds: ["v1"],
  serviceIds: [],
  services: [],
  firstSeenAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-01T00:00:00.000Z",
  results: {
    allowed: 1,
    blocked: 0,
    approval: 0,
    rateLimited: 0,
    unknown: 0,
  },
  governedBy: null,
  ...over,
});

const PATHS = [
  path({
    host: "api.github.com",
    pathPattern: "/repos/1",
    requests: 2,
    services: [{ id: "k1", name: "GitHub prod" }],
  }),
  path({
    host: "api.github.com",
    pathPattern: "/repos/2",
    requests: 10,
    services: [{ id: "k1", name: "GitHub prod" }],
    governedBy: {
      ruleId: "r1",
      ruleName: "Allow GitHub repos",
      scope: "organization",
      action: "allow",
      requireApproval: false,
    },
  }),
  path({
    host: "api.stripe.com",
    pathPattern: "/v1/charges",
    requests: 5,
    services: [
      { id: "k1", name: "GitHub prod" },
      { id: "k2", name: "Stripe key" },
    ],
  }),
  path({ host: "api.linear.app", pathPattern: "/graphql", requests: 3 }),
];

describe("learned path groups", () => {
  it("groups by domain, busiest group and busiest path first", () => {
    const groups = learnedPathGroups(PATHS, "domain");
    expect(groups.map((group) => group.label)).toEqual([
      "api.github.com",
      "api.stripe.com",
      "api.linear.app",
    ]);
    expect(groups[0]?.paths.map((one) => one.pathPattern)).toEqual([
      "/repos/2",
      "/repos/1",
    ]);
    expect(groups[0]).toMatchObject({
      pathCount: 2,
      requests: 12,
      applied: 1,
      unapplied: 1,
    });
  });

  it("groups by key or app, repeating a shared path under each", () => {
    const groups = learnedPathGroups(PATHS, "key");
    expect(groups.map((group) => group.label)).toEqual([
      "GitHub prod",
      "Stripe key",
      "No key or app",
    ]);
    expect(groups[0]?.pathCount).toBe(3);
    expect(groups[0]?.requests).toBe(17);
    expect(groups[1]?.paths.map((one) => one.pathPattern)).toEqual([
      "/v1/charges",
    ]);
    expect(groups[2]?.label).toBe("No key or app");
  });

  it("deduplicates domains and key or app names while grouping", () => {
    const duplicated = [
      path({
        host: "API.GitHub.com:443",
        pathPattern: "/a",
        requests: 3,
        services: [
          { id: "k1", name: "GitHub   prod" },
          { id: "k2", name: "gitHub prod" },
        ],
      }),
      path({
        host: "api.github.com.",
        pathPattern: "/b",
        requests: 2,
        services: [
          { id: "k3", name: "GitHub prod" },
          { id: "k4", name: "GitHub prod" },
        ],
      }),
    ];
    const byDomain = learnedPathGroups(duplicated, "domain");
    expect(byDomain.map((group) => group.label)).toEqual(["api.github.com"]);
    expect(byDomain[0]?.paths).toHaveLength(2);
    const byService = learnedPathGroups(duplicated, "key");
    expect(byService.map((group) => group.label)).toEqual(["GitHub prod"]);
    expect(byService[0]?.paths).toHaveLength(2);
  });

  it("caps the paths across groups in group order", () => {
    const capped = capLearnedPathGroups(learnedPathGroups(PATHS, "key"), 2);
    expect(capped).toHaveLength(1);
    expect(capped[0]?.shown).toBe(2);
    expect(capped[0]?.paths.map((one) => one.pathPattern)).toEqual([
      "/repos/2",
      "/v1/charges",
    ]);
  });

  it("filters by status and typed words", () => {
    expect(
      PATHS.filter((one) => matchesLearnedPathStatus(one, "applied")).map(
        (one) => one.pathPattern,
      ),
    ).toEqual(["/repos/2"]);
    expect(
      PATHS.filter((one) => matchesLearnedPathStatus(one, "unapplied")),
    ).toHaveLength(3);
    expect(
      matchingLearnedPaths(PATHS, "stripe").map((one) => one.pathPattern),
    ).toEqual(["/v1/charges"]);
    expect(matchingLearnedPaths(PATHS, "github prod").length).toBe(3);
    expect(matchingLearnedPaths(PATHS, "github").length).toBe(3);
    expect(matchingLearnedPaths(PATHS, "repos").length).toBe(2);
    expect(
      matchingLearnedPaths(PATHS, "charges").map((one) => one.pathPattern),
    ).toEqual(["/v1/charges"]);
    expect(
      matchingLearnedPaths(PATHS, "graphql").map((one) => one.pathPattern),
    ).toEqual(["/graphql"]);
    expect(matchingLearnedPaths(PATHS, "allow").length).toBe(1);
    expect(matchingLearnedPaths(PATHS, "GET").length).toBe(4);
    expect(matchingLearnedPaths(PATHS, "not applied")).toEqual([]);
    expect(matchingLearnedPaths(PATHS, "")).toHaveLength(4);
  });
});
