import type { PermissionLevel } from "@/lib/api/v2-services";
import type { ServiceRule } from "@/lib/api/v2-service-rules";
import type { OrgRuleUpdate } from "@/lib/api/v2-org-rules";
import { limitText } from "@/lib/screens/org-rules/rule-words";

/**
 * The words of a service's rules, kept apart from the component so they are
 * tested on their own. A rule's level is the gateway's: allow, ask first or
 * refuse.
 */

export const RULE_LEVEL_WORDS: Record<PermissionLevel, string> = {
  allow: "Allow",
  ask: "Ask first",
  never: "Refuse",
};

/** The gateway's level for a rule: allow, ask first or refuse. */
export const levelOf = (
  rule: Pick<ServiceRule, "action" | "requireApproval">,
): PermissionLevel =>
  rule.action === "block" ? "never" : rule.requireApproval ? "ask" : "allow";

/**
 * The stored fields for a level. The PATCH sends only the level: a limit the
 * rule already has stays stored (and applies again when the rule is Allow),
 * while Refuse clears the approval it cannot use.
 */
export const levelBody = (level: PermissionLevel): OrgRuleUpdate =>
  level === "never"
    ? { action: "block", requireApproval: false }
    : { action: "allow", requireApproval: level === "ask" };

/** The targets that matched the service, one per line in mono. */
export const targetsText = (rule: Pick<ServiceRule, "targets">): string =>
  rule.targets.map((target) => target.label).join(" · ");

/** "600 per hour", or null when the rule has no limit. */
export const rateLimitText = (
  rule: Pick<ServiceRule, "rateLimit" | "rateLimitWindow">,
): string | null => limitText(rule);

/** The rule's body conditions or access limit in words, or null. */
export const conditionsText = (
  rule: Pick<ServiceRule, "conditions">,
): string | null => {
  const conditions = rule.conditions;
  if (conditions === null) return null;
  if (Array.isArray(conditions)) {
    if (conditions.length === 0) return null;
    return `When ${conditions
      .map(
        (one) =>
          `${one.key === undefined ? "the body" : `body.${one.key}`} contains "${one.text}"`,
      )
      .join(" and ")}`;
  }
  const entries = Object.entries(conditions);
  if (entries.length === 0) return null;
  return `Access limit: ${entries
    .map(([key, values]) => `${key} (${values.length})`)
    .join(", ")}`;
};

/** The people and groups a rule is narrowed to, in words, or null. */
export const identitiesText = (
  rule: Pick<ServiceRule, "identities">,
): string | null => {
  const people = rule.identities.filter((one) => one.type === "user").length;
  const groups = rule.identities.filter((one) => one.type === "group").length;
  const parts: string[] = [];
  if (people > 0) parts.push(`${people} ${people === 1 ? "person" : "people"}`);
  if (groups > 0) parts.push(`${groups} ${groups === 1 ? "group" : "groups"}`);
  return parts.length === 0 ? null : `For ${parts.join(" and ")}`;
};

/** Conditions and people/group scope together, or null when unrestricted. */
export const scopeText = (
  rule: Pick<ServiceRule, "conditions" | "identities">,
): string | null => {
  const parts = [conditionsText(rule), identitiesText(rule)].filter(
    (text): text is string => text !== null,
  );
  return parts.length === 0 ? null : parts.join(" · ");
};

export interface ServiceRuleFilter {
  /** Words to look for: every word must be in the rule's name, targets,
   *  level or description. An empty query keeps every rule. */
  query: string;
  /** One level, or null for every level. */
  level: PermissionLevel | null;
}

export const NO_RULE_FILTER: ServiceRuleFilter = { query: "", level: null };

const LEVEL_SEARCH_WORDS: Record<PermissionLevel, string> = {
  allow: "allow allowed",
  ask: "ask ask first approval",
  never: "refuse refused never block",
};

const haystackOf = (rule: ServiceRule): string => {
  const level = levelOf(rule);
  return [
    rule.name,
    rule.description ?? "",
    targetsText(rule),
    scopeText(rule) ?? "",
    rule.identities.map((one) => one.id).join(" "),
    RULE_LEVEL_WORDS[level],
    LEVEL_SEARCH_WORDS[level],
    rule.enabled ? "on" : "off",
    rule.source,
  ]
    .join(" ")
    .toLowerCase();
};

/** The rules that pass the search box and the level filter, in rule order. */
export const filterServiceRules = (
  rules: readonly ServiceRule[],
  filter: ServiceRuleFilter,
): ServiceRule[] => {
  const words = filter.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  return rules.filter((rule) => {
    if (filter.level !== null && levelOf(rule) !== filter.level) return false;
    if (words.length === 0) return true;
    const haystack = haystackOf(rule);
    return words.every((word) => haystack.includes(word));
  });
};

/** Whether the filter narrows anything: a "Clear" shows only then. */
export const isFiltering = (filter: ServiceRuleFilter): boolean =>
  filter.query.trim().length > 0 || filter.level !== null;
