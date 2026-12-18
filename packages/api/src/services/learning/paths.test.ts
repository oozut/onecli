import { describe, expect, it } from "vitest";

import { pathMatches } from "../../lib/path-match";
import {
  isVolatileSegment,
  learnPaths,
  normalizePath,
  pathPatternFor,
  type GovernedPath,
  type ObservedRequest,
} from "./paths";

const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes));

const row = (
  over: Partial<ObservedRequest> & { path: string },
): ObservedRequest => ({
  vaultId: "v1",
  host: "api.example.com",
  method: "GET",
  decision: "allowed",
  createdAt: at(0),
  ...over,
});

describe("isVolatileSegment", () => {
  it("calls ids, timestamps and hashes volatile", () => {
    expect(isVolatileSegment("12345")).toBe(true);
    expect(isVolatileSegment("2f3e1c0a-1b2c-4d5e-8f90-1a2b3c4d5e6f")).toBe(
      true,
    );
    expect(isVolatileSegment("f0e1d2c3b4a59687")).toBe(true);
    expect(isVolatileSegment("2026-01-01")).toBe(true);
    expect(isVolatileSegment("abc123def456ghi789")).toBe(true);
  });

  it("keeps words, versions and short slugs literal", () => {
    expect(isVolatileSegment("repos")).toBe(false);
    expect(isVolatileSegment("v1")).toBe(false);
    expect(isVolatileSegment("acme")).toBe(false);
    expect(isVolatileSegment("issues")).toBe(false);
  });
});

describe("normalizePath", () => {
  it("drops the query and folds doubled slashes", () => {
    expect(normalizePath("/repos/acme//issues?page=2")).toBe(
      "/repos/acme/issues",
    );
  });
});

describe("pathPatternFor", () => {
  it("wildcards a numeric id and keeps the words around it", () => {
    expect(pathPatternFor("/repos/123456/issues")).toBe("/repos/*/issues");
  });

  it("pins the depth when the LAST segment is an id", () => {
    const pattern = pathPatternFor("/repos/acme/issues/98765");
    expect(pattern).toBe("/repos/acme/issues/*/");
    // The pinned pattern matches the path it came from — and stays put.
    expect(pathMatches("/repos/acme/issues/98765", pattern ?? "")).toBe(true);
    expect(
      pathMatches("/repos/acme/issues/98765/comments", pattern ?? ""),
    ).toBe(false);
  });

  it("learns nothing from a host root or a bare wildcard", () => {
    expect(pathPatternFor("/")).toBeNull();
    expect(pathPatternFor("/123456")).toBeNull();
    expect(pathPatternFor("//")).toBeNull();
  });

  it("a relative path is not a path", () => {
    expect(pathPatternFor("repos/acme")).toBeNull();
  });
});

describe("learnPaths", () => {
  it("clusters the ids of one endpoint into one learned path", () => {
    const learned = learnPaths([
      row({ path: "/repos/1/issues" }),
      row({ path: "/repos/2/issues" }),
      row({ path: "/repos/2/issues", createdAt: at(5) }),
      row({ path: "/user" }),
    ]);
    expect(learned.map((p) => p.pathPattern)).toEqual([
      "/repos/*/issues",
      "/user",
    ]);
    const repos = learned[0]!;
    expect(repos.requests).toBe(3);
    expect(repos.distinctPaths).toBe(2);
    expect(repos.examplePath).toBe("/repos/1/issues");
    expect(repos.lastSeenAt).toEqual(at(5));
  });

  it("counts what the rules did with the paths", () => {
    const [waited] = learnPaths([
      row({ path: "/orders/42", method: "POST", decision: "approval" }),
    ]);
    expect(waited?.results.approval).toBe(1);
    expect(waited?.methods).toEqual(["POST"]);
  });

  it("a rule that covers every sampled path governs it", () => {
    const rules: GovernedPath[] = [
      {
        ruleId: "r1",
        ruleName: "Repos, read only",
        scope: "organization",
        action: "allow",
        requireApproval: false,
        hostPattern: "api.example.com",
        pathPattern: "/repos/*/issues",
        method: null,
      },
    ];
    const learned = learnPaths(
      [row({ path: "/repos/1/issues" }), row({ path: "/repos/2/issues" })],
      rules,
    );
    expect(learned[0]?.governedBy).toMatchObject({
      ruleId: "r1",
      ruleName: "Repos, read only",
    });
  });

  it("a rule that covers only one of the paths governs none of them", () => {
    const rules: GovernedPath[] = [
      {
        ruleId: "r1",
        ruleName: "One issue",
        scope: "workspace",
        action: "allow",
        requireApproval: false,
        hostPattern: "api.example.com",
        pathPattern: "/repos/1/issues",
        method: null,
      },
    ];
    const learned = learnPaths(
      [row({ path: "/repos/1/issues" }), row({ path: "/repos/2/issues" })],
      rules,
    );
    expect(learned[0]?.governedBy).toBeNull();
  });

  it("a method-scoped rule does not govern other methods", () => {
    const rules: GovernedPath[] = [
      {
        ruleId: "r1",
        ruleName: "Reads only",
        scope: "organization",
        action: "allow",
        requireApproval: false,
        hostPattern: "api.example.com",
        pathPattern: "/repos/acme",
        method: "GET",
      },
    ];
    const learned = learnPaths(
      [
        row({ path: "/repos/acme", method: "GET" }),
        row({ path: "/repos/acme", method: "POST" }),
      ],
      rules,
    );
    expect(learned[0]?.governedBy).toBeNull();
  });

  it("puts ungoverned paths first, then the busiest", () => {
    const rules: GovernedPath[] = [
      {
        ruleId: "r1",
        ruleName: "Home",
        scope: "organization",
        action: "allow",
        requireApproval: false,
        hostPattern: "api.example.com",
        pathPattern: "/user",
        method: null,
      },
    ];
    const learned = learnPaths(
      [
        row({ path: "/user" }),
        row({ path: "/user" }),
        row({ path: "/user" }),
        row({ path: "/repos/1" }),
        row({ path: "/repos/2" }),
      ],
      rules,
    );
    expect(learned.map((p) => p.pathPattern)).toEqual(["/repos/*/", "/user"]);
    expect(learned[0]?.governedBy).toBeNull();
    expect(learned[1]?.governedBy?.ruleId).toBe("r1");
  });

  it("leaves out paths under the minimum, and honours the limit", () => {
    const learned = learnPaths(
      [row({ path: "/a" }), row({ path: "/b" }), row({ path: "/b" })],
      [],
      { minRequests: 2 },
    );
    expect(learned.map((p) => p.pathPattern)).toEqual(["/b"]);
    expect(
      learnPaths([row({ path: "/a" }), row({ path: "/b" })], [], {
        limit: 1,
      }),
    ).toHaveLength(1);
  });

  it("keeps the vaults a pattern was seen on", () => {
    const [learned] = learnPaths([
      row({ path: "/a", vaultId: "v2" }),
      row({ path: "/a", vaultId: "v1" }),
    ]);
    expect(learned?.vaultIds).toEqual(["v1", "v2"]);
  });

  it("keeps the services that carried a pattern, once each", () => {
    const learned = learnPaths([
      row({ path: "/a", serviceIds: ["svc-b", "svc-a"] }),
      row({ path: "/a", serviceIds: ["svc-a"] }),
      row({ path: "/b", serviceIds: ["svc-c"] }),
    ]);
    const a = learned.find((p) => p.pathPattern === "/a");
    const b = learned.find((p) => p.pathPattern === "/b");
    expect(a?.serviceIds).toEqual(["svc-a", "svc-b"]);
    expect(b?.serviceIds).toEqual(["svc-c"]);
  });
});
