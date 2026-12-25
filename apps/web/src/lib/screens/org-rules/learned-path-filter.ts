import type { LearnedPath } from "@/lib/api/v2-learning";
import { matchesLearnedSearch } from "./learned-path-search";

/** What the learned-paths panel is narrowed to. null: every value. */
export interface LearnedPathFilter {
  /** One normalized domain. */
  domain: string | null;
  /** One normalized service name (an API key or an app connection). */
  service: string | null;
}

export const NO_LEARNED_PATH_FILTER: LearnedPathFilter = {
  domain: null,
  service: null,
};

export interface LearnedPathService {
  /** The normalized name used for filtering and grouping. */
  key: string;
  /** The name to show. */
  name: string;
}

/** A domain as grouping and filtering see it: lower-case, no port or final dot. */
export const normalizeLearnedDomain = (host: string): string =>
  host
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.+$/, "");

/** A key or app name for display: trimmed, with runs of whitespace collapsed. */
export const displayLearnedServiceName = (name: string): string =>
  name.trim().replace(/\s+/g, " ");

/** A key or app name as grouping and filtering see it. */
export const normalizeLearnedServiceName = (name: string): string =>
  displayLearnedServiceName(name).toLowerCase();

/** The hosts the learned paths were seen on, normalized and sorted. */
export const learnedDomains = (paths: readonly LearnedPath[]): string[] =>
  [...new Set(paths.map((path) => normalizeLearnedDomain(path.host)))].sort(
    (a, b) => a.localeCompare(b),
  );

/** The distinct key or app names that carried the learned paths, sorted. */
export const learnedServices = (
  paths: readonly LearnedPath[],
): LearnedPathService[] => {
  const byName = new Map<string, string>();
  for (const path of paths) {
    for (const service of path.services ?? []) {
      const key = normalizeLearnedServiceName(service.name);
      if (key === "" || byName.has(key)) continue;
      byName.set(key, displayLearnedServiceName(service.name));
    }
  }
  return [...byName.entries()]
    .map(([key, name]) => ({ key, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
};

export const filterLearnedPaths = (
  paths: readonly LearnedPath[],
  filter: LearnedPathFilter,
): LearnedPath[] => {
  const domain =
    filter.domain === null ? null : normalizeLearnedDomain(filter.domain);
  const service =
    filter.service === null
      ? null
      : normalizeLearnedServiceName(filter.service);
  return paths.filter(
    (path) =>
      (domain === null || normalizeLearnedDomain(path.host) === domain) &&
      (service === null ||
        (path.services ?? []).some(
          (one) => normalizeLearnedServiceName(one.name) === service,
        )),
  );
};

export const isFilteringLearnedPaths = (filter: LearnedPathFilter): boolean =>
  filter.domain !== null || filter.service !== null;

/** The domains a typed query narrows the list to, in order. */
export const matchingLearnedDomains = (
  domains: readonly string[],
  query: string,
): string[] => domains.filter((domain) => matchesLearnedSearch(domain, query));

/** The keys and apps a typed query narrows the list to, by name. */
export const matchingLearnedServices = (
  services: readonly LearnedPathService[],
  query: string,
): LearnedPathService[] =>
  services.filter((service) => matchesLearnedSearch(service.name, query));
