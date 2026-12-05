import { describe, expect, it } from "vitest";
import { evaluateNew } from "./evaluator";
import type { Decision } from "./types";
import type { NewRule, NewTarget, PolicyRequest } from "./types";

// Mirror of the gateway's `evaluate::endpoint_map_tests`: a `secret` or
// `connection` target may narrow WHICH requests it decides by path and method
// (the endpoint map writes one row per operation), instead of gating the whole
// host/app. Narrowing only ever removes matches — a target with neither field
// keeps the pre-map behavior every existing row relies on.

const HOST = "api.example.com";

const request = (over: Partial<PolicyRequest> = {}): PolicyRequest => ({
  host: HOST,
  path: "/v1/transfer",
  method: "POST",
  agentId: "agent-1",
  hasInjections: true,
  isLlmHost: false,
  injectedSecretIds: ["k1"],
  winningConnectionId: undefined,
  ...over,
});

const rule = (targets: NewTarget[], over: Partial<NewRule> = {}): NewRule => ({
  scope: "workspace",
  priority: 10,
  isDefault: false,
  source: "permission",
  name: "perm-1",
  identities: [],
  targets,
  action: "block",
  requireApproval: false,
  rateLimit: null,
  rateLimitWindow: null,
  conditions: null,
  ...over,
});

const secretTarget = (
  pathPattern: string | null,
  method: string | null,
): NewTarget => ({
  kind: "secret",
  secretId: "k1",
  hostPatterns: [HOST],
  pathPattern,
  method,
});

/** The decided action, plus whether the outcome was held (`requireApproval`). */
const decided = (
  r: NewRule,
  req: PolicyRequest,
): "allow" | "block" | "approval" => {
  const d: Decision = evaluateNew([r], req);
  if (d.action === "allow" && d.requireApproval === true) return "approval";
  return d.action;
};

describe("endpoint map: narrowed secret targets", () => {
  it("hits its operation and leaves the rest of the host", () => {
    const r = rule([secretTarget("/v1/transfer", "POST")]);
    expect(decided(r, request())).toBe("block");
    // Same path, another method: not this row's operation.
    expect(decided(r, request({ method: "GET" }))).toBe("allow");
    // Same method, another path.
    expect(decided(r, request({ path: "/v1/balance" }))).toBe("allow");
  });

  it("a path alone narrows every method on it", () => {
    const r = rule([secretTarget("/v1/transfer", null)]);
    expect(decided(r, request())).toBe("block");
    expect(decided(r, request({ method: "GET" }))).toBe("block");
    expect(decided(r, request({ path: "/v1/other" }))).toBe("allow");
  });

  it("a narrowed ask holds only its operation", () => {
    const r = rule([secretTarget("/v1/transfer", "POST")], {
      action: "allow",
      requireApproval: true,
    });
    expect(decided(r, request())).toBe("approval");
    expect(decided(r, request({ path: "/v1/balance", method: "GET" }))).toBe(
      "allow",
    );
  });

  it("a row with neither field still gates the whole host", () => {
    const r = rule([secretTarget(null, null)]);
    expect(decided(r, request())).toBe("block");
    expect(decided(r, request({ path: "/anything", method: "GET" }))).toBe(
      "block",
    );
  });
});

describe("endpoint map: narrowed connection targets", () => {
  const connectionTarget = (pathPattern: string | null): NewTarget => ({
    kind: "connection",
    connectionId: "c1",
    provider: "github",
    tools: [],
    pathPattern,
  });

  it("narrows the whole-app row by path", () => {
    const r = rule([connectionTarget("/repos/*")]);
    const hit = request({
      host: "api.github.com",
      path: "/repos/o/r",
      method: "GET",
      injectedSecretIds: [],
      winningConnectionId: "c1",
      hasInjections: true,
    });
    expect(decided(r, hit)).toBe("block");
    // The catalog host, outside the mapped path.
    expect(decided(r, { ...hit, path: "/user" })).toBe("allow");
  });
});
