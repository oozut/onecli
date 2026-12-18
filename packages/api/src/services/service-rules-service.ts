import { db } from "@onecli/db";
import type { AuthContext } from "../providers";
import {
  hostPatternsIntersect,
  pathPatternsIntersect,
} from "../lib/pattern-intersect";
import {
  accessLimitSchema,
  type CreatePolicyRuleInput,
} from "../validations/policy";
import { ruleConditionSchema } from "../validations/policy-rule";
import { networkHostPatternShapeError } from "../validations/secret";
import {
  AUDIT_ACTIONS,
  AUDIT_RESOURCES,
  AUDIT_SOURCE,
  withAuditTx,
} from "./audit-service";
import { ServiceError } from "./errors";
import {
  createPolicyRule,
  listPolicyRules,
  type PolicyTargetDto,
} from "./policy-service";
import {
  loadEnforcedOrgRules,
  ruleFingerprint,
  type FingerprintAction,
  type FingerprintRateLimit,
} from "./rule-fingerprint";
import { profileIdsOfVaults, vaultIdsOfRules } from "./rule-vault-identities";
import { getServiceDetails } from "./service-details-service";
import type { ServiceKind } from "./service-service";

/**
 * A service's rules: the policy rules that decide requests for the service's
 * own hosts and paths. Learning and org rules are written for the whole
 * organization; this is the same rules read from the service's side, so a
 * path rule made for a host shows up under every service that answers on it,
 * with its level (allow / ask first / refuse) managed here.
 *
 * A rule matches a service when one of its targets does:
 * - a network target whose host pattern (and path pattern, when both name
 *   one) can meet one of the service's hosts;
 * - a secret target for every key at the vault level (`secretScope:
 *   "workspace"`) — an organization rule can only name an organization-scoped
 *   secret by id, never a vault's own key;
 * - an app target for the service's provider (connections are not listed for
 *   the same reason: an organization rule can only name an organization-scoped
 *   connection, not a vault service).
 *
 * Only organization rules not narrowed to other vaults are listed: a rule
 * that names vaults applies only to the service when its vault is one of
 * them, and a rule that names none applies everywhere. The service's own
 * permission (the Manage sheet) is stored as a permission row and is left
 * out here.
 */

/** The rule book's marker, in the `x-onecli-rule-book` extension. */
export const SERVICE_RULE_BOOK_SCHEMA = "onecli.service-rules/v2";

/** The older, flat rule-book marker. Accepted on import, never exported. */
export const LEGACY_SERVICE_RULE_BOOK_SCHEMA = "onecli.service-rules/v1";

/** The OpenAPI version the exported rule book follows. */
export const SERVICE_RULE_BOOK_OPENAPI_VERSION = "3.1.0";

/** The most rules one import applies, after validation. */
export const SERVICE_RULE_IMPORT_MAX = 200;

/** The most targets one rule of a rule book may carry, matching an
 *  organization rule's own target limit. */
export const SERVICE_RULE_TARGETS_MAX = 100;

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type RuleMethod = (typeof METHODS)[number];

const isMethod = (value: string): value is RuleMethod =>
  (METHODS as readonly string[]).includes(value);

/** The request pattern of one host of a service. */
interface ServiceHost {
  hostPattern: string;
  pathPattern: string | null;
}

/** The service a rule list is answered for. */
interface ServiceFace {
  id: string;
  name: string;
  kind: ServiceKind;
  vaultId: string;
  /** The app/provider for an app or LLM key; null for a plain API key. */
  provider: string | null;
  hosts: ServiceHost[];
}

/** One body condition, as `/v2` answers it (`text`, never `value`). */
export interface ServiceRuleCondition {
  target: "body";
  operator: "contains";
  text: string;
  key?: string;
}

/** A connection's access limit, keyed by resource axis. */
export type ServiceRuleAccessLimit =
  | { repositories: string[] }
  | { folders: string[] }
  | { driveFolders: string[] };

/** Body conditions or an access limit; null for none. */
export type ServiceRuleConditions =
  | ServiceRuleCondition[]
  | ServiceRuleAccessLimit;

/** A person or group a rule is narrowed to; empty: every agent. */
export interface ServiceRuleIdentity {
  type: "user" | "group";
  id: string;
}

/** One target of a rule, as it matched the service. */
export interface ServiceRuleTarget {
  kind: "network" | "secret" | "app";
  /** The target in words, for the screen. */
  label: string;
  hostPattern: string | null;
  pathPattern: string | null;
  method: string | null;
}

/** One rule that decides requests for the service. */
export interface ServiceRuleView {
  id: string;
  name: string;
  description: string | null;
  source: string;
  enabled: boolean;
  action: "allow" | "block";
  requireApproval: boolean;
  rateLimit: number | null;
  rateLimitWindow: "minute" | "hour" | "day" | null;
  /** Body conditions or an access limit, when the rule has one. */
  conditions: ServiceRuleConditions | null;
  /** The people and groups the rule is narrowed to; empty: every agent. */
  identities: ServiceRuleIdentity[];
  /** The targets that matched this service. */
  targets: ServiceRuleTarget[];
}

export interface ServiceRulesView {
  service: {
    id: string;
    name: string;
    kind: ServiceKind;
    vaultId: string;
    hosts: string[];
  };
  rules: ServiceRuleView[];
}

export { hostPatternsIntersect, pathPatternsIntersect };

/** The service as the matcher needs it; fences the vault and the org. */
const serviceFace = async (
  caller: AuthContext,
  serviceId: string,
): Promise<ServiceFace> => {
  const view = await getServiceDetails(caller, serviceId);
  if (view.kind === "app") {
    return {
      id: view.id,
      name: view.name,
      kind: view.kind,
      vaultId: view.vaultId,
      provider: view.app,
      hosts: view.hosts.map((hostPattern) => ({
        hostPattern,
        pathPattern: null,
      })),
    };
  }
  // A key's path narrowing is not on the service wire; read it beside the
  // host the wire carries.
  const secret = await db.secret.findFirst({
    where: {
      id: view.id,
      scope: "workspace",
      workspaceId: view.vaultId,
      workspace: { organizationId: caller.organizationId },
    },
    select: { hostPattern: true, pathPattern: true },
  });
  return {
    id: view.id,
    name: view.name,
    kind: view.kind,
    vaultId: view.vaultId,
    provider: view.app,
    hosts: [
      {
        hostPattern: secret?.hostPattern ?? view.hosts[0] ?? "",
        pathPattern: secret?.pathPattern ?? null,
      },
    ],
  };
};

const networkLabel = (
  hostPattern: string,
  pathPattern: string | null,
  method: string | null,
): string =>
  `${hostPattern}${pathPattern ?? ""}${method === null ? "" : ` (${method})`}`;

/** Stored conditions as `/v2` answers them: body conditions carry `text`. */
const conditionsOut = (stored: unknown): ServiceRuleConditions | null => {
  if (stored === null || stored === undefined) return null;
  if (Array.isArray(stored)) {
    const out: ServiceRuleCondition[] = [];
    for (const one of stored) {
      const parsed = ruleConditionSchema.safeParse(one);
      if (!parsed.success) continue;
      const { value, ...rest } = parsed.data;
      out.push({ ...rest, text: value });
    }
    return out;
  }
  if (typeof stored === "object") {
    const parsed = accessLimitSchema.safeParse(stored);
    return parsed.success ? parsed.data : null;
  }
  return null;
};

/** A canonical key for conditions, so different conditions differ. */
const conditionsKeyOf = (conditions: ServiceRuleConditions | null): string => {
  if (conditions === null) return "";
  if (Array.isArray(conditions)) {
    if (conditions.length === 0) return "";
    return JSON.stringify(
      conditions.map((one) => ({
        target: one.target,
        operator: one.operator,
        text: one.text,
        ...(one.key === undefined ? {} : { key: one.key }),
      })),
    );
  }
  return JSON.stringify(
    Object.entries(conditions)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, values]) => [key, [...values].sort()]),
  );
};

/** Wire conditions back to the stored shape `createPolicyRule` takes. */
const conditionsIn = (
  conditions: ServiceRuleConditions | null | undefined,
): CreatePolicyRuleInput["conditions"] | undefined => {
  if (conditions === null || conditions === undefined) return undefined;
  if (Array.isArray(conditions)) {
    if (conditions.length === 0) return undefined;
    return conditions.map(({ text, ...rest }) => ({
      ...rest,
      value: text,
    }));
  }
  return conditions;
};

/** How one target matches the service, or null when it does not. */
const matchTarget = (
  target: PolicyTargetDto,
  face: ServiceFace,
): ServiceRuleTarget | null => {
  switch (target.kind) {
    case "network": {
      const meets = face.hosts.some(
        (host) =>
          hostPatternsIntersect(target.hostPattern, host.hostPattern) &&
          pathPatternsIntersect(target.pathPattern, host.pathPattern),
      );
      if (!meets) return null;
      return {
        kind: "network",
        label: networkLabel(
          target.hostPattern,
          target.pathPattern,
          target.method,
        ),
        hostPattern: target.hostPattern,
        pathPattern: target.pathPattern,
        method: target.method,
      };
    }
    case "secret": {
      if (face.kind === "app") return null;
      // An organization rule can name a specific secret only at the
      // organization level; vault keys are reached as "every key" at the
      // vault level.
      if (target.secretId !== null || target.secretScope !== "workspace") {
        return null;
      }
      return {
        kind: "secret",
        label: "Every key",
        hostPattern: null,
        pathPattern: null,
        method: null,
      };
    }
    case "app": {
      if (face.provider === null || target.provider !== face.provider)
        return null;
      return {
        kind: "app",
        label:
          target.tools.length === 0
            ? `Every ${target.provider} tool`
            : `${target.provider} tools: ${target.tools.join(", ")}`,
        hostPattern: null,
        pathPattern: null,
        method: null,
      };
    }
    case "connection": {
      // Organization rules can only reference organization-scoped
      // connections; a vault connection is not one of them.
      return null;
    }
  }
};

/** The rules that decide requests for one service, in rule order. */
export const listServiceRules = async (
  caller: AuthContext,
  serviceId: string,
): Promise<ServiceRulesView> => {
  const face = await serviceFace(caller, serviceId);
  const rules = await listPolicyRules(
    { organizationId: caller.organizationId },
    "draft",
  );
  const vaultsByRule = await vaultIdsOfRules(
    caller.organizationId,
    rules.map((rule) => rule.id),
  );

  const listed: ServiceRuleView[] = [];
  for (const rule of rules) {
    const namedVaults = vaultsByRule.get(rule.id) ?? [];
    // A rule narrowed to other vaults does not decide this service.
    if (namedVaults.length > 0 && !namedVaults.includes(face.vaultId)) continue;
    const targets = rule.targets.flatMap((target) => {
      const matched = matchTarget(target, face);
      return matched === null ? [] : [matched];
    });
    if (targets.length === 0) continue;
    listed.push({
      id: rule.id,
      name: rule.name,
      description: rule.description,
      source: rule.source,
      enabled: rule.enabled,
      action: rule.action === "block" ? "block" : "allow",
      requireApproval: rule.requireApproval,
      rateLimit: rule.rateLimit,
      rateLimitWindow:
        rule.rateLimitWindow === "minute" ||
        rule.rateLimitWindow === "hour" ||
        rule.rateLimitWindow === "day"
          ? rule.rateLimitWindow
          : null,
      conditions: conditionsOut(rule.conditions),
      identities: rule.identities.flatMap((identity) =>
        identity.type === "user" || identity.type === "group"
          ? [{ type: identity.type, id: identity.id }]
          : [],
      ),
      targets,
    });
  }

  return {
    service: {
      id: face.id,
      name: face.name,
      kind: face.kind,
      vaultId: face.vaultId,
      hosts: face.hosts.map((host) => host.hostPattern),
    },
    rules: listed,
  };
};

// ── A service's rule book ───────────────────────────────────────────────────
//
// One service's path rules as an OpenAPI 3.1 document: `info` and `paths`
// follow the OpenAPI shape, while the `x-onecli-rule-book` extension carries
// the authoritative rule settings (level, limit, enabled, targets) that
// OpenAPI cannot express. Export writes it; import applies it back — and only
// ever creates organization rules, narrowed to the service's vault, validated
// against the service's hosts, with a dry run by default and an existing rule
// skipped. The older flat `onecli.service-rules/v1` document is still read.

/** One level of a rule book: the same words the learning document uses. */
export interface ServiceRuleBookControl {
  action: FingerprintAction;
  rateLimit: FingerprintRateLimit | null;
}

export interface ServiceRuleBookTarget {
  hostPattern: string;
  pathPattern: string | null;
  method: string | null;
}

export interface ServiceRuleBookRule {
  name: string | null;
  enabled: boolean;
  control: ServiceRuleBookControl;
  conditions: ServiceRuleConditions | null;
  identities: ServiceRuleIdentity[];
  targets: ServiceRuleBookTarget[];
}

/** One target under a path of the OpenAPI `paths` view. */
export interface ServiceRuleBookPathRule {
  name: string;
  enabled: boolean;
  hostPattern: string;
  pathPattern: string | null;
  method: string | null;
  control: ServiceRuleBookControl;
  conditions: ServiceRuleConditions | null;
  identities: ServiceRuleIdentity[];
}

/** The rule book's settings, under the superseding extension standard. */
export interface ServiceRuleBookExtension {
  schema: typeof SERVICE_RULE_BOOK_SCHEMA;
  exportedAt: string;
  service: { name: string; kind: ServiceKind; hosts: string[] };
  rules: ServiceRuleBookRule[];
}

/** The OpenAPI 3.1 rule book document. */
export interface ServiceRuleBook {
  openapi: typeof SERVICE_RULE_BOOK_OPENAPI_VERSION;
  info: { title: string; version: string; description: string };
  paths: Record<string, { "x-onecli-rules": ServiceRuleBookPathRule[] }>;
  "x-onecli-rule-book": ServiceRuleBookExtension;
}

/** One rule of a document, as an import reads it. */
export interface ServiceRuleBookRuleInput {
  name?: string | null;
  enabled?: boolean;
  control: ServiceRuleBookControl;
  conditions?: ServiceRuleConditions | null;
  identities?: ServiceRuleIdentity[];
  targets: ServiceRuleBookTarget[];
}

/** What an import reads: either an OpenAPI 3.1 rule book or the legacy v1. */
export interface ServiceRuleBookDocument {
  openapi?: string;
  info?: unknown;
  paths?: unknown;
  "x-onecli-rule-book"?: {
    schema?: string;
    rules?: ServiceRuleBookRuleInput[];
  };
  schema?: string;
  rules?: ServiceRuleBookRuleInput[];
}

export interface ServiceRuleImportOutcome {
  index: number;
  name: string;
  outcome: "create" | "exists" | "invalid";
  reason?: string;
  ruleId?: string;
}

export interface ServiceRuleImportAnswer {
  dryRun: boolean;
  entries: ServiceRuleImportOutcome[];
  created: number;
  skipped: number;
  invalid: number;
}

const controlOf = (rule: {
  action: string;
  requireApproval: boolean;
  rateLimit: number | null;
  rateLimitWindow: string | null;
}): ServiceRuleBookControl => ({
  action:
    rule.action === "block" ? "deny" : rule.requireApproval ? "ask" : "allow",
  rateLimit:
    rule.rateLimit === null || rule.rateLimitWindow === null
      ? null
      : {
          count: rule.rateLimit,
          window: rule.rateLimitWindow as "minute" | "hour" | "day",
        },
});

/** The OpenAPI path key for a pattern: paths must start with "/". */
const pathKeyOf = (pathPattern: string | null): string => {
  if (pathPattern === null || pathPattern === "*") return "/{anyPath}";
  return pathPattern.startsWith("/") ? pathPattern : `/${pathPattern}`;
};

/** The path rules of one service, as an OpenAPI 3.1 rule book. */
export const exportServiceRules = async (
  caller: AuthContext,
  serviceId: string,
): Promise<ServiceRuleBook> => {
  const listed = await listServiceRules(caller, serviceId);
  const rules: ServiceRuleBookRule[] = [];
  const byPath = new Map<string, ServiceRuleBookPathRule[]>();
  for (const rule of listed.rules) {
    const targets: ServiceRuleBookTarget[] = rule.targets.flatMap((target) =>
      target.kind === "network" && target.hostPattern !== null
        ? [
            {
              hostPattern: target.hostPattern,
              pathPattern: target.pathPattern,
              method: target.method,
            },
          ]
        : [],
    );
    if (targets.length === 0) continue;
    const control = controlOf(rule);
    rules.push({
      name: rule.name,
      enabled: rule.enabled,
      control,
      conditions: rule.conditions,
      identities: rule.identities,
      targets,
    });
    for (const target of targets) {
      const key = pathKeyOf(target.pathPattern);
      const entries = byPath.get(key) ?? [];
      entries.push({
        name: rule.name,
        enabled: rule.enabled,
        hostPattern: target.hostPattern,
        pathPattern: target.pathPattern,
        method: target.method,
        control,
        conditions: rule.conditions,
        identities: rule.identities,
      });
      byPath.set(key, entries);
    }
  }
  const paths: ServiceRuleBook["paths"] = Object.fromEntries(
    [...byPath.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, entries]) => [path, { "x-onecli-rules": entries }]),
  );
  return {
    openapi: SERVICE_RULE_BOOK_OPENAPI_VERSION,
    info: {
      title: `OneCLI rule book: ${listed.service.name}`,
      version: "1.0.0",
      description:
        "Endpoint rules for one OneCLI service. x-onecli-rule-book carries the authoritative rule settings; the OpenAPI paths describe where they apply.",
    },
    paths,
    "x-onecli-rule-book": {
      schema: SERVICE_RULE_BOOK_SCHEMA,
      exportedAt: new Date().toISOString(),
      service: {
        name: listed.service.name,
        kind: listed.service.kind,
        hosts: listed.service.hosts,
      },
      rules,
    },
  };
};

const NAME_VERB: Record<FingerprintAction, string> = {
  allow: "Allow",
  ask: "Ask for",
  deny: "Never",
};

const defaultRuleName = (
  control: ServiceRuleBookControl,
  target: ServiceRuleBookTarget,
): string => {
  const name = `${NAME_VERB[control.action]} ${networkLabel(
    target.hostPattern,
    target.pathPattern,
    target.method,
  )}`;
  return name.length <= 255 ? name : `${name.slice(0, 252)}...`;
};

const IMPORT_LIMIT_REFUSED = `A rule book may carry at most ${SERVICE_RULE_IMPORT_MAX} rules.`;

/** The fingerprints of the enforced rules that apply to one vault. */
const applicableFingerprints = async (
  organizationId: string,
  vaultId: string,
): Promise<Set<string>> => {
  const rules = await loadEnforcedOrgRules(organizationId, {
    includeDisabled: true,
  });
  const fingerprints = new Set<string>();
  for (const rule of rules) {
    if (rule.vaultIds.length > 0 && !rule.vaultIds.includes(vaultId)) continue;
    const control: ServiceRuleBookControl = controlOf(rule);
    const conditionsKey = conditionsKeyOf(conditionsOut(rule.conditions));
    for (const target of rule.targets) {
      if (target.kind !== "network" || target.hostPattern === null) continue;
      fingerprints.add(
        ruleFingerprint(
          target.hostPattern,
          target.pathPattern ?? "*",
          control,
          {
            requireApproval: rule.requireApproval,
            enabled: rule.enabled,
            method: target.method,
            conditional: conditionsKey !== "",
            conditions: conditionsKey,
          },
        ),
      );
    }
  }
  return fingerprints;
};

const validateTarget = (
  target: ServiceRuleBookTarget,
  face: ServiceFace,
): string | null => {
  const problem = networkHostPatternShapeError(target.hostPattern);
  if (problem !== null) return problem;
  if (target.method !== null && !isMethod(target.method)) {
    return `Unknown method "${target.method}".`;
  }
  const meets = face.hosts.some(
    (host) =>
      hostPatternsIntersect(target.hostPattern, host.hostPattern) &&
      pathPatternsIntersect(target.pathPattern, host.pathPattern),
  );
  if (!meets) {
    return `"${networkLabel(
      target.hostPattern,
      target.pathPattern,
      target.method,
    )}" does not match any host of this service.`;
  }
  return null;
};

/**
 * Applies a service's rule book as organization rules, narrowed to the
 * service's vault. `dryRun` (the default) reports what would happen and
 * writes nothing. A rule whose targets are all enforced already is `exists`;
 * a rule whose control is impossible, or whose target does not meet the
 * service's hosts, is `invalid` with the reason.
 */
const rulesOfDocument = (
  document: ServiceRuleBookDocument,
): ServiceRuleBookRuleInput[] => {
  const extension = document["x-onecli-rule-book"];
  if (extension !== undefined) {
    if (document.openapi !== SERVICE_RULE_BOOK_OPENAPI_VERSION) {
      throw new ServiceError(
        "UNPROCESSABLE",
        "The rule book must be an OpenAPI 3.1 document.",
      );
    }
    if (extension.schema !== SERVICE_RULE_BOOK_SCHEMA) {
      throw new ServiceError(
        "UNPROCESSABLE",
        "This file is not a OneCLI service rule book.",
      );
    }
    return extension.rules ?? [];
  }
  if (document.schema === LEGACY_SERVICE_RULE_BOOK_SCHEMA) {
    return document.rules ?? [];
  }
  throw new ServiceError(
    "UNPROCESSABLE",
    "This file is not a OneCLI service rule book.",
  );
};

export const importServiceRules = async (
  auth: AuthContext,
  serviceId: string,
  document: ServiceRuleBookDocument,
  { dryRun }: { dryRun: boolean },
): Promise<ServiceRuleImportAnswer> => {
  const documentRules = rulesOfDocument(document);
  if (documentRules.length === 0) {
    throw new ServiceError("UNPROCESSABLE", "The rule book carries no rules.");
  }
  if (documentRules.length > SERVICE_RULE_IMPORT_MAX) {
    throw new ServiceError("UNPROCESSABLE", IMPORT_LIMIT_REFUSED);
  }

  const face = await serviceFace(auth, serviceId);
  const profileIds = await profileIdsOfVaults(auth.organizationId, [
    face.vaultId,
  ]);
  const existing = await applicableFingerprints(
    auth.organizationId,
    face.vaultId,
  );

  const entries: ServiceRuleImportOutcome[] = [];
  let created = 0;
  let skipped = 0;
  let invalid = 0;

  for (const [index, rule] of documentRules.entries()) {
    const enabled = rule.enabled ?? true;
    const first = rule.targets[0];
    const base = {
      index,
      name:
        rule.name?.trim() ||
        (first === undefined ? "Rule" : defaultRuleName(rule.control, first)),
    };
    if (
      rule.targets.length === 0 ||
      rule.targets.length > SERVICE_RULE_TARGETS_MAX
    ) {
      entries.push({
        ...base,
        outcome: "invalid",
        reason: `A rule carries 1 to ${SERVICE_RULE_TARGETS_MAX} targets.`,
      });
      invalid += 1;
      continue;
    }
    const bad = rule.targets
      .map((target) => validateTarget(target, face))
      .find((problem) => problem !== null);
    if (bad !== undefined && bad !== null) {
      entries.push({ ...base, outcome: "invalid", reason: bad });
      invalid += 1;
      continue;
    }

    const requireApproval = rule.control.action === "ask";
    const conditions = rule.conditions ?? null;
    const conditionsKey = conditionsKeyOf(conditions);
    const identities = rule.identities ?? [];
    const fingerprintOf = (target: ServiceRuleBookTarget): string =>
      ruleFingerprint(
        target.hostPattern,
        target.pathPattern ?? "*",
        rule.control,
        {
          requireApproval,
          enabled,
          method: target.method,
          conditional: conditionsKey !== "",
          conditions: conditionsKey,
        },
      );
    const fresh = rule.targets.filter(
      (target) => !existing.has(fingerprintOf(target)),
    );
    if (fresh.length === 0) {
      entries.push({ ...base, outcome: "exists" });
      skipped += 1;
      continue;
    }
    if (dryRun) {
      entries.push({ ...base, outcome: "create" });
      created += 1;
      for (const target of fresh) existing.add(fingerprintOf(target));
      continue;
    }

    try {
      const made = await withAuditTx(
        (tx) =>
          createPolicyRule(
            { organizationId: auth.organizationId },
            {
              name: base.name,
              enabled,
              action: rule.control.action === "deny" ? "block" : "allow",
              ...(requireApproval ? { requireApproval: true } : {}),
              ...(conditionsIn(conditions) !== undefined
                ? { conditions: conditionsIn(conditions) }
                : {}),
              ...(identities.length > 0 ? { identities } : {}),
              ...(rule.control.rateLimit
                ? {
                    rateLimit: rule.control.rateLimit.count,
                    rateLimitWindow: rule.control.rateLimit.window,
                  }
                : {}),
              targets: fresh.map((target) => ({
                kind: "network" as const,
                hostPattern: target.hostPattern,
                ...(target.pathPattern !== null
                  ? { pathPattern: target.pathPattern }
                  : {}),
                ...(target.method !== null
                  ? { method: target.method as RuleMethod }
                  : {}),
              })),
            },
            auth.userId,
            tx,
            { profileIds },
          ),
        (madeRule) => ({
          organizationId: auth.organizationId,
          userId: auth.userId,
          userEmail: auth.userEmail,
          resource: AUDIT_RESOURCES.POLICY,
          source: AUDIT_SOURCE.API,
          action: AUDIT_ACTIONS.CREATE,
          metadata: {
            ruleId: madeRule.id,
            name: madeRule.name,
            serviceId,
            serviceRules: true,
          },
        }),
      );
      entries.push({ ...base, outcome: "create", ruleId: made.id });
      created += 1;
      for (const target of fresh) existing.add(fingerprintOf(target));
    } catch (error) {
      entries.push({
        ...base,
        outcome: "invalid",
        reason:
          error instanceof ServiceError
            ? error.message
            : "The rule could not be written.",
      });
      invalid += 1;
    }
  }

  return { dryRun, entries, created, skipped, invalid };
};
