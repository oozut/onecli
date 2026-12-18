import type { OrgRule } from "@/lib/api/v2-org-rules";
import { appliesTo, doesOf, targetsText, type Does } from "./rule-words";

/**
 * The search box and level filter of the Rules screen, kept apart from the
 * component so they are tested on their own.
 */
export interface RuleFilter {
  /** Words to look for: every word must be in the rule's name, targets,
   *  vaults, description, level or source. An empty query keeps every rule. */
  query: string;
  /** One level (allow / ask / never), or null for every level. */
  does: Does | null;
}

export const NO_RULE_FILTER: RuleFilter = { query: "", does: null };

export const RULE_FILTER_LABEL: Record<Does, string> = {
  allow: "Allow",
  ask: "Ask first",
  never: "Refuse",
};

const DOES_SEARCH_WORDS: Record<Does, string> = {
  allow: "allow allowed",
  ask: "ask ask first approval",
  never: "never refuse refused block",
};

const haystackOf = (
  rule: OrgRule,
  vaultNames: ReadonlyMap<string, string>,
): string => {
  const does = doesOf(rule);
  return [
    rule.name,
    rule.description ?? "",
    targetsText(rule),
    appliesTo(rule, vaultNames),
    RULE_FILTER_LABEL[does],
    DOES_SEARCH_WORDS[does],
    rule.source,
  ]
    .join(" ")
    .toLowerCase();
};

/** The rules that pass the search box and the level filter, in rule order. */
export const filterRules = (
  rules: readonly OrgRule[],
  filter: RuleFilter,
  vaultNames: ReadonlyMap<string, string> = new Map(),
): OrgRule[] => {
  const words = filter.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  return rules.filter((rule) => {
    if (filter.does !== null && doesOf(rule) !== filter.does) return false;
    if (words.length === 0) return true;
    const haystack = haystackOf(rule, vaultNames);
    return words.every((word) => haystack.includes(word));
  });
};

export const isFilteringRules = (filter: RuleFilter): boolean =>
  filter.query.trim().length > 0 || filter.does !== null;
