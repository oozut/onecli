import { db } from "@onecli/db";

/**
 * What a rule says, as one comparable string: the parts that decide whether
 * two rules would do the same thing. Used to skip a rule an import would only
 * duplicate (the learning document and a service's rule book).
 *
 * Every part is included, so a rule narrowed differently is never mistaken
 * for the same: a method-scoped or body-conditional rule is not an
 * unconditional one, and the vaults a rule names are part of the key.
 */
export type FingerprintAction = "allow" | "ask" | "deny";

export interface FingerprintRateLimit {
  count: number;
  window: "minute" | "hour" | "day";
}

export interface FingerprintControl {
  action: FingerprintAction;
  rateLimit: FingerprintRateLimit | null;
}

export interface FingerprintScope {
  requireApproval: boolean;
  /** A switched-off rule is not the same rule as a switched-on one. */
  enabled?: boolean;
  method?: string | null;
  conditional?: boolean;
  /** Canonical conditions; two rules with different conditions differ. */
  conditions?: string;
  /** Vault slugs the rule is narrowed to. Empty: every vault. */
  slugs?: readonly string[];
}

export const ruleFingerprint = (
  host: string,
  pathPattern: string,
  control: FingerprintControl,
  {
    requireApproval,
    enabled = true,
    method = null,
    conditional = false,
    conditions = "",
    slugs = [],
  }: FingerprintScope,
): string =>
  [
    host,
    pathPattern,
    control.action,
    requireApproval ? "ask" : "",
    control.rateLimit?.count ?? "",
    control.rateLimit?.window ?? "",
    method ?? "",
    conditional ? "cond" : "",
    conditions,
    enabled ? "" : "off",
    [...new Set(slugs)].sort().join(","),
  ].join("|");

/** One network target, flattened for matching and fingerprinting. */
export interface EnforcedRuleTarget {
  kind: string;
  provider: string | null;
  tools: string[];
  connectionId: string | null;
  secretId: string | null;
  secretScope: string | null;
  hostPattern: string | null;
  pathPattern: string | null;
  method: string | null;
}

/** One organization rule enforced now, with the vaults it names. */
export interface EnforcedOrgRule {
  id: string;
  name: string;
  source: string;
  action: string;
  requireApproval: boolean;
  rateLimit: number | null;
  rateLimitWindow: string | null;
  conditions: unknown;
  enabled: boolean;
  /** Vault ids of the rule's vault identities; empty: every vault. */
  vaultIds: string[];
  targets: EnforcedRuleTarget[];
}

/**
 * The organization's published rules of the active generation (equipment
 * dropped, enabled rules only unless `includeDisabled` is set) with their
 * vault identities resolved to vault ids. Mirrors the reflections' load; the
 * caller fences the organization.
 */
export const loadEnforcedOrgRules = async (
  organizationId: string,
  { includeDisabled = false }: { includeDisabled?: boolean } = {},
): Promise<EnforcedOrgRule[]> => {
  const generation = await db.policyRuleV2.aggregate({
    where: { scope: "organization", organizationId, status: "published" },
    _max: { generation: true },
  });
  if (generation._max.generation === null) return [];
  const rules = await db.policyRuleV2.findMany({
    where: {
      scope: "organization",
      organizationId,
      status: "published",
      generation: generation._max.generation,
      ...(includeDisabled ? {} : { enabled: true }),
      source: { not: "equipment" },
    },
    include: { targets: true, identities: true },
  });
  const profileIds = [
    ...new Set(
      rules.flatMap((rule) =>
        rule.identities.flatMap((one) =>
          one.profileId ? [one.profileId] : [],
        ),
      ),
    ),
  ];
  const links =
    profileIds.length === 0
      ? []
      : await db.accessProfileVault.findMany({
          where: { organizationId, profileId: { in: profileIds } },
          select: { profileId: true, vaultId: true },
        });
  const vaultsOfProfile = new Map<string, string[]>();
  for (const link of links) {
    const held = vaultsOfProfile.get(link.profileId) ?? [];
    held.push(link.vaultId);
    vaultsOfProfile.set(link.profileId, held);
  }
  return rules.map((rule) => ({
    id: rule.id,
    name: rule.name,
    source: rule.source,
    action: rule.action,
    requireApproval: rule.requireApproval,
    rateLimit: rule.rateLimit,
    rateLimitWindow: rule.rateLimitWindow,
    conditions: rule.conditions,
    enabled: rule.enabled,
    vaultIds: [
      ...new Set(
        rule.identities.flatMap((one) =>
          one.profileId ? (vaultsOfProfile.get(one.profileId) ?? []) : [],
        ),
      ),
    ],
    targets: rule.targets.map((target) => ({
      kind: target.kind,
      provider: target.appProvider,
      tools: target.appTools,
      connectionId: target.appConnectionId,
      secretId: target.secretId,
      secretScope: target.secretScope,
      hostPattern: target.hostPattern,
      pathPattern: target.pathPattern,
      method: target.method,
    })),
  }));
};
