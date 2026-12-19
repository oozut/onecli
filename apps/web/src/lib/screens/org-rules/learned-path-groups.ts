import type { LearnedPath } from "@/lib/api/v2-learning";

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

const matchesWords = (text: string, query: string): boolean => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const lower = text.toLowerCase();
  return words.every((word) => lower.includes(word));
};

const searchableText = (path: LearnedPath): string =>
  [
    path.host,
    path.pathPattern,
    path.examplePath,
    path.methods.join(" "),
    (path.services ?? []).map((service) => service.name).join(" "),
    path.governedBy?.ruleName ?? "",
    path.governedBy?.scope ?? "",
    path.governedBy?.action ?? "",
    path.governedBy?.requireApproval ? "ask approval" : "",
    path.governedBy === null ? "not applied yet" : "already applied",
  ].join(" ");

/** Paths matching a typed query across host, path, services and rule name. */
export const matchingLearnedPaths = (
  paths: readonly LearnedPath[],
  query: string,
): LearnedPath[] =>
  query.trim() === ""
    ? [...paths]
    : paths.filter((path) => matchesWords(searchableText(path), query));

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
 * by their domain. A path carried by two services is listed under each;
 * a path with no service id is listed under "No key or app". Groups and
 * paths both put the most-used first.
 */
export const learnedPathGroups = (
  paths: readonly LearnedPath[],
  grouping: LearnedPathGrouping,
): LearnedPathGroup[] => {
  const raw = new Map<string, { label: string; paths: LearnedPath[] }>();
  for (const path of paths) {
    if (grouping === "domain") {
      groupOf(raw, `domain:${path.host}`, path.host, path);
      continue;
    }
    const services = path.services ?? [];
    if (services.length === 0) {
      groupOf(raw, "service:none", "No key or app", path);
      continue;
    }
    for (const service of services) {
      groupOf(raw, `service:${service.id}`, service.name, path);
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
