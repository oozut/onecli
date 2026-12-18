import type { LearnedPath } from "@/lib/api/v2-learning";

/** What the learned-paths panel is narrowed to. null: every value. */
export interface LearnedPathFilter {
  /** One exact host, as the request log recorded it. */
  domain: string | null;
  /** One service id (an API key or an app connection). */
  service: string | null;
}

export const NO_LEARNED_PATH_FILTER: LearnedPathFilter = {
  domain: null,
  service: null,
};

export interface LearnedPathService {
  id: string;
  name: string;
}

/** The hosts the learned paths were seen on, sorted. */
export const learnedDomains = (paths: readonly LearnedPath[]): string[] =>
  [...new Set(paths.map((path) => path.host))].sort((a, b) =>
    a.localeCompare(b),
  );

/** The keys and apps that carried the learned paths, under their names. */
export const learnedServices = (
  paths: readonly LearnedPath[],
): LearnedPathService[] => {
  const byId = new Map<string, string>();
  for (const path of paths) {
    for (const service of path.services ?? []) {
      byId.set(service.id, service.name);
    }
  }
  return [...byId.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
};

export const filterLearnedPaths = (
  paths: readonly LearnedPath[],
  filter: LearnedPathFilter,
): LearnedPath[] =>
  paths.filter(
    (path) =>
      (filter.domain === null || path.host === filter.domain) &&
      (filter.service === null ||
        (path.services ?? []).some((service) => service.id === filter.service)),
  );

export const isFilteringLearnedPaths = (filter: LearnedPathFilter): boolean =>
  filter.domain !== null || filter.service !== null;

/** Whether every word typed occurs in the text, ignoring case. */
const matches = (text: string, query: string): boolean => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const lower = text.toLowerCase();
  return words.every((word) => lower.includes(word));
};

/** The domains a typed query narrows the list to, in order. */
export const matchingLearnedDomains = (
  domains: readonly string[],
  query: string,
): string[] => domains.filter((domain) => matches(domain, query));

/** The keys and apps a typed query narrows the list to, by name. */
export const matchingLearnedServices = (
  services: readonly LearnedPathService[],
  query: string,
): LearnedPathService[] =>
  services.filter((service) => matches(service.name, query));
