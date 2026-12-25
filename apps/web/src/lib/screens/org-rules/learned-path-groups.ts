import type { LearnedPath } from "@/lib/api/v2-learning";
import {
  displayLearnedServiceName,
  normalizeLearnedDomain,
  normalizeLearnedServiceName,
} from "./learned-path-filter";
import { matchesLearnedSearch } from "./learned-path-search";

/** Whether a learned path is already decided by a rule. */
export type LearnedPathStatus = "all" | "unapplied" | "applied";

/** How the learned paths are grouped for reading. */
export type LearnedPathGrouping = "key" | "domain";

export const LEARNED_STATUS_LABEL: Record<LearnedPathStatus, string> = {
  all: "All",
  unapplied: "Not applied yet",
  applied: "Already applied",
};

export const LEARNED_GROUPING_LABEL: Record<LearnedPathGrouping, string> = {
  key: "Key or app",
  domain: "Domain",
};

export const isLearnedPathApplied = (path: LearnedPath): boolean =>
  path.governedBy !== null;

/** Whether a path belongs to the chosen status. */
export const matchesLearnedPathStatus = (
  path: LearnedPath,
  status: LearnedPathStatus,
): boolean =>
  status === "all" ||
  (status === "applied"
    ? isLearnedPathApplied(path)
    : !isLearnedPathApplied(path));

const governorWords = (path: LearnedPath): string => {
  const governor = path.governedBy;
  if (governor === null) return "";
  if (governor.action === "block") return "refuse never block";
  return governor.requireApproval ? "ask first approval ask" : "allow allowed";
};

const searchableText = (path: LearnedPath): string =>
  [
    path.host,
    path.pathPattern,
    path.examplePath,
    ...(path.services ?? []).map((service) => service.name),
    ...path.methods,
    path.governedBy?.ruleName ?? "",
    governorWords(path),
  ].join(" ");

/**
 * Paths matching a typed query across the visible path data: domain,
 * path pattern and example, carrying key/app names, methods, and the rule
 * that governs it (when one does).
 */
export const matchingLearnedPaths = (
  paths: readonly LearnedPath[],
  query: string,
): LearnedPath[] =>
  paths.filter((path) => matchesLearnedSearch(searchableText(path), query));

/** The order inside a group: busiest paths first, then the pattern. */
const byUsage = (a: LearnedPath, b: LearnedPath): number =>
  b.requests - a.requests || a.key.localeCompare(b.key);

export interface LearnedPathGroup {
  id: string;
  label: string;
  kind: LearnedPathGrouping;
  /** Paths in this group, busiest first. */
  paths: LearnedPath[];
  pathCount: number;
  /** Total requests of the paths in this group. */
  requests: number;
  applied: number;
  unapplied: number;
}

const groupOf = (
  groups: Map<string, { label: string; paths: LearnedPath[] }>,
  id: string,
  label: string,
  path: LearnedPath,
): void => {
  const group = groups.get(id) ?? { label, paths: [] };
  group.paths.push(path);
  groups.set(id, group);
};

/**
 * The learned paths grouped either by the key or app that carried them or
 * by their normalized domain. A path carried by two differently named
 * services is listed under each; services sharing one name are one group,
 * and a path with no service is listed under "No key or app". Groups and
 * paths both put the most-used first.
 */
export const learnedPathGroups = (
  paths: readonly LearnedPath[],
  grouping: LearnedPathGrouping,
): LearnedPathGroup[] => {
  const raw = new Map<string, { label: string; paths: LearnedPath[] }>();
  for (const path of paths) {
    if (grouping === "domain") {
      const host = normalizeLearnedDomain(path.host);
      groupOf(raw, `domain:${host}`, host, path);
      continue;
    }
    const names = new Map<string, string>();
    for (const service of path.services ?? []) {
      const key = normalizeLearnedServiceName(service.name);
      if (key === "" || names.has(key)) continue;
      names.set(key, displayLearnedServiceName(service.name));
    }
    if (names.size === 0) {
      groupOf(raw, "service:none", "No key or app", path);
      continue;
    }
    for (const [key, name] of names) {
      groupOf(raw, `service:${key}`, name, path);
    }
  }
  return [...raw.entries()]
    .map(([id, group]): LearnedPathGroup => {
      const groupPaths = [...group.paths].sort(byUsage);
      const applied = groupPaths.filter(isLearnedPathApplied).length;
      return {
        id,
        label: group.label,
        kind: grouping,
        paths: groupPaths,
        pathCount: groupPaths.length,
        requests: groupPaths.reduce((sum, path) => sum + path.requests, 0),
        applied,
        unapplied: groupPaths.length - applied,
      };
    })
    .sort((a, b) => b.requests - a.requests || a.label.localeCompare(b.label));
};

export interface ShownLearnedPathGroup extends LearnedPathGroup {
  /** How many of the group's paths are included after the cap. */
  shown: number;
}

/**
 * Keeps the first `limit` paths across groups in group order, so a capped
 * view still shows whole groups from the busiest down.
 */
export const capLearnedPathGroups = (
  groups: readonly LearnedPathGroup[],
  limit: number,
): ShownLearnedPathGroup[] => {
  let remaining = Math.max(0, limit);
  const out: ShownLearnedPathGroup[] = [];
  for (const group of groups) {
    if (remaining <= 0) break;
    const paths = group.paths.slice(0, remaining);
    if (paths.length === 0) continue;
    out.push({ ...group, paths, shown: paths.length });
    remaining -= paths.length;
  }
  return out;
};
