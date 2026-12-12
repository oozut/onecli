import { hostMatches, pathMatches } from "../../lib/path-match";

/**
 * Learning, the pure half: what a month of gateway requests says about the
 * paths an agent really uses, and which of those no rule governs yet.
 *
 * Nothing here reads or writes anything. The requests come from the same
 * `request_logs` rows the Activity screen draws (method, host, path,
 * decision), so learning adds no collection of its own: it is a read of
 * what the gateway already kept.
 *
 * The patterns it proposes are matched with the SAME matcher the gateway
 * enforces (`pathMatches`, `hostMatches` — both pinned to the shared
 * corpus), so a suggestion can never describe a request the gateway would
 * read differently.
 */

/** A row of the request log, as learning reads it. */
export interface ObservedRequest {
  vaultId: string;
  host: string;
  method: string;
  path: string;
  /** `allowed` | `blocked` | `approval` | `rate_limited`; null on old rows. */
  decision: string | null;
  createdAt: Date;
}

/** One network target of one enforced rule, flattened for the coverage test. */
export interface GovernedPath {
  ruleId: string;
  ruleName: string;
  scope: "organization" | "workspace";
  action: "allow" | "block";
  requireApproval: boolean;
  hostPattern: string;
  /** Absent: the rule's whole host. */
  pathPattern: string | null;
  /** The one method the target names; null = every method. */
  method: string | null;
}

/** The rule that already governs a learned path, if one does. */
export interface LearnedPathGovernor {
  ruleId: string;
  ruleName: string;
  scope: "organization" | "workspace";
  action: "allow" | "block";
  requireApproval: boolean;
}

/** What the rules did with the requests of one learned path. */
export interface LearnedPathResults {
  allowed: number;
  blocked: number;
  approval: number;
  rateLimited: number;
  /** Rows written before the decision column existed. */
  unknown: number;
}

export interface LearnedPath {
  /** Stable across reads for the same host and pattern. */
  key: string;
  host: string;
  /** The pattern, already pinned to the depth the requests had. */
  pathPattern: string;
  methods: string[];
  requests: number;
  /** Distinct request paths behind the pattern (at most the sample size). */
  distinctPaths: number;
  examplePath: string;
  vaultIds: string[];
  firstSeenAt: Date;
  lastSeenAt: Date;
  results: LearnedPathResults;
  /** "ask" when the paths wait for a person or carry writes; else "allow". */
  suggestion: "allow" | "ask";
  /** The enforced rule that already decides these paths; null = ungoverned. */
  governedBy: LearnedPathGovernor | null;
}

/** How many distinct paths one pattern keeps for its depth check. */
const SAMPLE_PATHS = 25;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{16,}$/i;
const DIGITS = /^\d+$/;
const DATE = /^\d{4}-\d{2}-\d{2}([T_ _-].*)?$/;
const OPAQUE = /^[A-Za-z0-9_-]{16,}$/;

/**
 * Whether a path segment is an id rather than a word: a number, a UUID, a
 * commit hash or a long opaque token. Those are the segments a rule should
 * wildcard, and the only ones it does — replacing a real word with `*`
 * would make the pattern match paths the agent never used.
 */
export const isVolatileSegment = (segment: string): boolean => {
  if (segment.length === 0) return false;
  if (DIGITS.test(segment)) return true;
  if (UUID.test(segment)) return true;
  if (DATE.test(segment)) return true;
  if (HEX.test(segment) && segment.length >= 16) return true;
  return OPAQUE.test(segment) && /\d/.test(segment) && /[A-Za-z]/.test(segment);
};

/** A request path without its query string, with doubled slashes folded. */
export const normalizePath = (path: string): string => {
  const bare = path.split("?")[0] ?? path;
  return bare.replace(/\/{2,}/g, "/");
};

/**
 * The pattern for one request path: volatile segments become `*`, and a
 * volatile LAST segment keeps its depth by ending the pattern in `/`
 * (`/repos/acme/1` becomes `/repos/acme/*` plus a trailing slash). A bare
 * trailing `*` would match
 * deeper paths too — the slash is what pins it.
 *
 * Returns null when nothing would be learned: a pattern with no literal
 * segment (the root, or only wildcards) is the whole host, not a path.
 */
export const pathPatternFor = (path: string): string | null => {
  const normalized = normalizePath(path);
  if (!normalized.startsWith("/")) return null;
  const segments = normalized.split("/");
  const templated = segments
    .map((segment) => (isVolatileSegment(segment) ? "*" : segment))
    .join("/");
  const literal = templated
    .split("/")
    .some((segment) => segment.length > 0 && segment !== "*");
  if (!literal) return null;
  const pinned =
    templated.length > 1 && templated.endsWith("*") && !templated.endsWith("*/")
      ? `${templated}/`
      : templated;
  // A pinned pattern must still accept the path it came from.
  return pathMatches(normalized, pinned) ? pinned : null;
};

/** Whether a request method changes state, and so deserves a person. */
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const emptyResults = (): LearnedPathResults => ({
  allowed: 0,
  blocked: 0,
  approval: 0,
  rateLimited: 0,
  unknown: 0,
});

const countResult = (results: LearnedPathResults, decision: string | null) => {
  switch (decision) {
    case "allowed":
      results.allowed += 1;
      break;
    case "blocked":
      results.blocked += 1;
      break;
    case "approval":
      results.approval += 1;
      break;
    case "rate_limited":
      results.rateLimited += 1;
      break;
    default:
      results.unknown += 1;
  }
};

interface Cluster {
  host: string;
  pathPattern: string;
  paths: Set<string>;
  methods: Set<string>;
  vaultIds: Set<string>;
  requests: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  results: LearnedPathResults;
}

const clusterKey = (host: string, pathPattern: string): string =>
  `${host}\u0000${pathPattern}`;

/**
 * The first enforced rule that decides EVERY sampled path of this cluster:
 * its host pattern matches the host, its method (when one is named) matches
 * every method seen, and its path pattern matches every sampled path. A rule
 * that covers only some of them does not govern the learned path — the
 * suggestion is still open.
 */
const governorOf = (
  host: string,
  cluster: Cluster,
  rules: readonly GovernedPath[],
): LearnedPathGovernor | null => {
  const paths = [...cluster.paths];
  for (const rule of rules) {
    if (!hostMatches(host, rule.hostPattern)) continue;
    if (
      rule.method !== null &&
      [...cluster.methods].some(
        (method) => method.toUpperCase() !== rule.method?.toUpperCase(),
      )
    ) {
      continue;
    }
    const pattern = rule.pathPattern ?? "*";
    if (!paths.every((path) => pathMatches(path, pattern))) continue;
    return {
      ruleId: rule.ruleId,
      ruleName: rule.ruleName,
      scope: rule.scope,
      action: rule.action,
      requireApproval: rule.requireApproval,
    };
  }
  return null;
};

export interface LearnOptions {
  /** Paths seen fewer times than this are left out. Default 1. */
  minRequests?: number;
  /** At most this many suggestions are returned. Default 200. */
  limit?: number;
}

/**
 * The learned paths of a batch of requests, ungoverned first and busiest
 * first: what an agent really does, and where a rule would settle it.
 */
export const learnPaths = (
  rows: readonly ObservedRequest[],
  rules: readonly GovernedPath[] = [],
  options: LearnOptions = {},
): LearnedPath[] => {
  const minRequests = Math.max(1, options.minRequests ?? 1);
  const limit = Math.max(1, options.limit ?? 200);
  const clusters = new Map<string, Cluster>();

  for (const row of rows) {
    const pattern = pathPatternFor(row.path);
    if (pattern === null) continue;
    const key = clusterKey(row.host, pattern);
    const seen = clusters.get(key);
    const path = normalizePath(row.path);
    if (seen === undefined) {
      const results = emptyResults();
      countResult(results, row.decision);
      clusters.set(key, {
        host: row.host,
        pathPattern: pattern,
        paths: new Set([path]),
        methods: new Set([row.method.toUpperCase()]),
        vaultIds: new Set([row.vaultId]),
        requests: 1,
        firstSeenAt: row.createdAt,
        lastSeenAt: row.createdAt,
        results,
      });
      continue;
    }
    if (seen.paths.size < SAMPLE_PATHS) seen.paths.add(path);
    seen.methods.add(row.method.toUpperCase());
    seen.vaultIds.add(row.vaultId);
    seen.requests += 1;
    if (row.createdAt < seen.firstSeenAt) seen.firstSeenAt = row.createdAt;
    if (row.createdAt > seen.lastSeenAt) seen.lastSeenAt = row.createdAt;
    countResult(seen.results, row.decision);
  }

  const learned: LearnedPath[] = [];
  for (const cluster of clusters.values()) {
    if (cluster.requests < minRequests) continue;
    const paths = [...cluster.paths].sort();
    const methods = [...cluster.methods].sort();
    learned.push({
      key: `${cluster.host} ${cluster.pathPattern}`,
      host: cluster.host,
      pathPattern: cluster.pathPattern,
      methods,
      requests: cluster.requests,
      distinctPaths: cluster.paths.size,
      examplePath: paths[0] ?? cluster.pathPattern,
      vaultIds: [...cluster.vaultIds].sort(),
      firstSeenAt: cluster.firstSeenAt,
      lastSeenAt: cluster.lastSeenAt,
      results: cluster.results,
      suggestion: suggestionFor(cluster, methods),
      governedBy: governorOf(cluster.host, cluster, rules),
    });
  }

  learned.sort((a, b) => {
    const uncovered =
      Number(a.governedBy !== null) - Number(b.governedBy !== null);
    if (uncovered !== 0) return uncovered;
    if (a.requests !== b.requests) return b.requests - a.requests;
    return a.key.localeCompare(b.key);
  });
  return learned.slice(0, limit);
};

/**
 * The default action a suggestion proposes. A path that waited for a person,
 * or that carries a write, is proposed as "ask" — a rule that makes the
 * person's attention explicit. A read that already flowed is proposed as
 * "allow", so the access becomes a stated rule instead of an accident.
 */
const suggestionFor = (
  cluster: Cluster,
  methods: readonly string[],
): "allow" | "ask" => {
  if (cluster.results.approval > 0) return "ask";
  if (methods.some((method) => WRITE_METHODS.has(method))) return "ask";
  return "allow";
};
