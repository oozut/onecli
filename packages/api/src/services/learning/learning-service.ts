import { db } from "@onecli/db";
import type { AuthContext } from "../../providers";
import {
  AUDIT_ACTIONS,
  AUDIT_RESOURCES,
  AUDIT_SOURCE,
  withAuditTx,
} from "../audit-service";
import { ServiceError } from "../errors";
import {
  loadRulesForSimulation,
  loadWorkspaceRulesForSimulation,
} from "../policy-simulate/load-rules";
import { networkHostPatternShapeError } from "../../validations/secret";
import { createPolicyRule } from "../policy-service";
import { profileIdsOfVaults } from "../rule-vault-identities";
import { readableVaultIds } from "../vault-activity-service";
import {
  learnPaths,
  type GovernedPath,
  type LearnedPath,
  type ObservedRequest,
} from "./paths";

/**
 * Learning, the reading half: the paths in the request log that agents
 * really used, clustered into patterns and checked against the rules that
 * are enforced now. A path no rule decides is a suggestion; accepting one
 * writes an ordinary policy rule, so what was learned becomes what the
 * gateway enforces — nothing else.
 *
 * The log is the Activity screen's own table, read through the same vault
 * fence: an admin learns from the vaults they can read, and nothing else.
 */

/** The longest span learning reads, and the default. */
export const LEARNING_MAX_DAYS = 90;
export const LEARNING_DEFAULT_DAYS = 30;

/**
 * The newest rows one read considers. A month of a busy vault can hold
 * more; the newest requests are the ones that describe current usage, and
 * a fixed cap keeps the read bounded.
 */
const MAX_ROWS = 20_000;

export interface LearnParameters {
  /** Only this vault's requests. Default: every vault the caller can read. */
  vaultId?: string;
  /** Days of the log to read, 1..LEARNING_MAX_DAYS. Default 30. */
  days?: number;
}

const sinceFrom = (days: number): Date =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000);

const decisionsToRequests = (row: {
  workspaceId: string;
  host: string;
  method: string;
  path: string;
  decision: string | null;
  createdAt: Date;
}): ObservedRequest => ({
  vaultId: row.workspaceId,
  host: row.host,
  method: row.method,
  path: row.path,
  decision: row.decision,
  createdAt: row.createdAt,
});

/**
 * The network targets of the rules enforced now, organization first, then
 * the workspace rules of every vault the log mentions — two queries for the
 * workspaces, whatever their count. These are the same reads the reflections
 * use, so learning sees exactly what the gateway sees: enabled, published,
 * generation-pinned.
 */
const governedPaths = async (
  organizationId: string,
  vaultIds: readonly string[],
): Promise<GovernedPath[]> => {
  // The vault ids come from the rows this read already fenced (they are
  // vaults the caller can read), so the workspace read needs no second
  // fence: no other vault's id can reach this list.
  const rows = (
    await Promise.all([
      loadRulesForSimulation(
        { scope: "organization", organizationId },
        "published",
      ),
      loadWorkspaceRulesForSimulation(vaultIds, "published"),
    ])
  ).flat();

  return rows.flatMap((row) =>
    row.targets
      .filter((target) => target.kind === "network" && target.hostPattern)
      .map((target) => ({
        ruleId: row.id,
        ruleName: row.name,
        scope:
          row.scope === "workspace"
            ? ("workspace" as const)
            : ("organization" as const),
        action:
          row.action === "block" ? ("block" as const) : ("allow" as const),
        requireApproval: row.requireApproval,
        hostPattern: target.hostPattern ?? "",
        pathPattern: target.pathPattern,
        method: target.method,
      })),
  );
};

/** The learned paths of one organization's request log. */
export const learnedPathsFor = async (
  caller: AuthContext,
  { vaultId, days = LEARNING_DEFAULT_DAYS }: LearnParameters,
): Promise<LearnedPath[]> => {
  const span = Math.min(Math.max(1, Math.trunc(days)), LEARNING_MAX_DAYS);
  const readable = await readableVaultIds(caller, vaultId);
  if (readable.length === 0) return [];

  const rows = await db.requestLog.findMany({
    where: {
      workspaceId: { in: readable },
      createdAt: { gte: sinceFrom(span) },
    },
    orderBy: { createdAt: "desc" },
    take: MAX_ROWS,
    select: {
      workspaceId: true,
      host: true,
      method: true,
      path: true,
      decision: true,
      createdAt: true,
    },
  });
  if (rows.length === 0) return [];

  const observed = rows.map(decisionsToRequests);
  const seenVaults = [...new Set(observed.map((row) => row.vaultId))];
  const governed = await governedPaths(caller.organizationId, seenVaults);
  return learnPaths(observed, governed);
};

/** What accepting a suggestion writes: an ordinary network rule. */
export interface AcceptLearnedPathInput {
  hostPattern: string;
  pathPattern: string;
  /** "ask" writes an allow rule that requires approval. */
  action: "allow" | "ask" | "block";
  /** "N per window" on an allow rule; never on a block. */
  rateLimit?: { count: number; window: "minute" | "hour" | "day" };
  /** The vaults the rule is narrowed to; empty = the whole organization. */
  vaultIds?: string[];
  /** Otherwise named after the pattern it settles. */
  name?: string;
}

/** The verb a rule is named with, per action. */
const NAME_VERB: Record<AcceptLearnedPathInput["action"], string> = {
  allow: "Allow",
  ask: "Ask for",
  block: "Never",
};

/** The name a suggestion is given when the person does not supply one. */
export const learnedRuleName = (
  input: Pick<AcceptLearnedPathInput, "hostPattern" | "pathPattern" | "action">,
): string => {
  const name = `${NAME_VERB[input.action]} ${input.hostPattern}${input.pathPattern}`;
  return name.length <= 255 ? name : `${name.slice(0, 252)}...`;
};

/**
 * Writes the rule a learned path proposes — an organization rule, narrowed
 * to the vaults it was seen on when the caller names any. It is enforced
 * when the call returns, like every other rule write.
 */
export const acceptLearnedPath = async (
  auth: AuthContext,
  input: AcceptLearnedPathInput,
) => {
  // Every caller (the accept route, an import document) goes through the
  // same checks the route's schema applies: a host pattern the matcher
  // cannot honour, a path that is not rooted, or a host-wide deny are all
  // refused here, not only at the HTTP edge.
  const hostProblem = networkHostPatternShapeError(input.hostPattern);
  if (hostProblem !== null) {
    throw new ServiceError("UNPROCESSABLE", hostProblem);
  }
  if (!input.pathPattern.startsWith("/")) {
    throw new ServiceError("UNPROCESSABLE", "A path pattern starts with /.");
  }
  if (input.action === "block" && input.pathPattern === "/*") {
    throw new ServiceError(
      "UNPROCESSABLE",
      "Blocking every path of a host needs the Rules screen.",
    );
  }
  const vaultIds = input.vaultIds ?? [];
  const profileIds = await profileIdsOfVaults(auth.organizationId, vaultIds);
  const name = input.name?.trim() || learnedRuleName(input);

  return withAuditTx(
    (tx) =>
      createPolicyRule(
        { organizationId: auth.organizationId },
        {
          name,
          action: input.action === "block" ? "block" : "allow",
          ...(input.action === "ask" ? { requireApproval: true } : {}),
          ...(input.rateLimit
            ? {
                rateLimit: input.rateLimit.count,
                rateLimitWindow: input.rateLimit.window,
              }
            : {}),
          targets: [
            {
              kind: "network",
              hostPattern: input.hostPattern,
              pathPattern: input.pathPattern,
            },
          ],
        },
        auth.userId,
        tx,
        { profileIds },
      ),
    (made) => ({
      organizationId: auth.organizationId,
      userId: auth.userId,
      userEmail: auth.userEmail,
      resource: AUDIT_RESOURCES.POLICY,
      source: AUDIT_SOURCE.API,
      action: AUDIT_ACTIONS.CREATE,
      metadata: {
        ruleId: made.id,
        name: made.name,
        learned: true,
        hostPattern: input.hostPattern,
        pathPattern: input.pathPattern,
      },
    }),
  );
};

/** The refusal `profileIdsOfVaults` gives for a vault that is not yours. */
export { FOREIGN_VAULT_MESSAGE } from "../rule-vault-identities";
export type { LearnedPath };

// ── Export and import ───────────────────────────────────────────────────────
//
// A learning document is the learned paths of a span, in the same shape the
// `/v2` API answers them, plus the one thing an observation cannot know: the
// control a person chose for each path. The document is portable — vaults are
// named by their slug, never by an id — so an admin can review it, keep it, or
// take it to another deployment and import it as rules.
//
// Import only ever CREATES rules. It never edits, deletes or widens one: a
// path whose rule already exists is reported as `exists` and left alone, and a
// document is capped so a bad file cannot flood the scope.

/** The document's own marker. A different schema is refused whole. */
export const LEARNING_DOCUMENT_SCHEMA = "onecli.learning/v1";

/** The most paths one import applies, after validation. */
export const LEARNING_IMPORT_MAX = 200;

/** The action a document names, in the rule model's terms. */
export type LearningAction = "allow" | "ask" | "deny";

/** What one path's control says. */
export interface LearningControl {
  action: LearningAction;
  /** "N per hour". Only an allow (with or without approval) may carry one. */
  rateLimit: { count: number; window: "minute" | "hour" | "day" } | null;
  /** The vaults the rule is narrowed to, by slug. Never empty. */
  vaultSlugs: string[];
}

/** One learned path, as a document carries it. */
export interface LearningExportPath {
  host: string;
  pathPattern: string;
  methods: string[];
  requests: number;
  distinctPaths: number;
  examplePath: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  results: LearnedPath["results"];
  control: LearningControl;
}

/** A path the export could not name portably, and why. */
export interface OmittedLearnedPath {
  host: string;
  pathPattern: string;
  reason: "vault-without-slug";
}

export interface LearningDocument {
  schema: typeof LEARNING_DOCUMENT_SCHEMA;
  exportedAt: Date;
  paths: LearningExportPath[];
  omitted: OmittedLearnedPath[];
}

/**
 * One path as an import reads it: the export's fields, with the instants as
 * the file carries them (ISO strings). Import never reads them — they are the
 * evidence a person reviews, not part of the rule.
 */
export type LearningImportPath = Omit<
  LearningExportPath,
  "firstSeenAt" | "lastSeenAt"
> & { firstSeenAt: string | Date; lastSeenAt: string | Date };

/** What an import reads: the same paths, with the header already parsed. */
export interface LearningImportDocument {
  schema: string;
  paths: LearningImportPath[];
}

/** The slug of each vault, `null` for a vault that has none; org-fenced. */
const vaultSlugsById = async (
  organizationId: string,
  vaultIds: readonly string[],
): Promise<Map<string, string | null>> => {
  if (vaultIds.length === 0) return new Map();
  const rows = await db.workspace.findMany({
    where: { id: { in: [...new Set(vaultIds)] }, organizationId },
    select: { id: true, slug: true },
  });
  return new Map(rows.map((row) => [row.id, row.slug]));
};

/**
 * The learnings of a span, ready to be written to a file. Every path carries
 * the control the panel proposes (ask first); the person edits the file, or
 * re-imports it unchanged. A path seen on a vault with no slug cannot be named
 * portably — it is listed under `omitted`, never dropped.
 */
export const exportLearnedPaths = async (
  caller: AuthContext,
  parameters: LearnParameters,
): Promise<LearningDocument> => {
  const learned = await learnedPathsFor(caller, parameters);
  const slugs = await vaultSlugsById(
    caller.organizationId,
    learned.flatMap((path) => path.vaultIds),
  );
  const paths: LearningExportPath[] = [];
  const omitted: OmittedLearnedPath[] = [];
  for (const path of learned) {
    const vaultSlugs: string[] = [];
    for (const id of path.vaultIds) {
      const slug = slugs.get(id);
      if (slug === null || slug === undefined) break;
      vaultSlugs.push(slug);
    }
    if (vaultSlugs.length !== path.vaultIds.length) {
      omitted.push({
        host: path.host,
        pathPattern: path.pathPattern,
        reason: "vault-without-slug",
      });
      continue;
    }
    paths.push({
      host: path.host,
      pathPattern: path.pathPattern,
      methods: path.methods,
      requests: path.requests,
      distinctPaths: path.distinctPaths,
      examplePath: path.examplePath,
      firstSeenAt: path.firstSeenAt,
      lastSeenAt: path.lastSeenAt,
      results: path.results,
      control: { action: "ask", rateLimit: null, vaultSlugs },
    });
  }
  return {
    schema: LEARNING_DOCUMENT_SCHEMA,
    exportedAt: new Date(),
    paths,
    omitted,
  };
};

/** One entry's fate, so an apply can be read and explained. */
export interface LearningImportOutcome {
  index: number;
  host: string;
  pathPattern: string;
  action: LearningAction;
  outcome: "create" | "exists" | "invalid";
  /** Why it was refused, in words the person can act on. */
  reason?: string;
  ruleId?: string;
}

export interface LearningImportAnswer {
  dryRun: boolean;
  entries: LearningImportOutcome[];
  created: number;
  skipped: number;
  invalid: number;
}

const IMPORT_LIMIT_REFUSED = `A document may carry at most ${LEARNING_IMPORT_MAX} paths.`;

const NOT_YOUR_SLUG = (slug: string) =>
  `No vault of this organization has the slug "${slug}".`;

const DENY_WITH_LIMIT =
  "A rate limit needs an allow rule: a refused path is never limited.";

/** One identity of one rule, as a comparable string. */
const fingerprintOf = (
  host: string,
  pathPattern: string,
  control: Pick<LearningControl, "action" | "rateLimit">,
  slugs: readonly string[],
  requireApproval: boolean,
  { method, conditional }: { method: string | null; conditional: boolean },
): string =>
  [
    host,
    pathPattern,
    control.action,
    requireApproval ? "ask" : "",
    control.rateLimit?.count ?? "",
    control.rateLimit?.window ?? "",
    // A rule narrowed by method or by body conditions is not the same rule
    // as an unconditional import: the fingerprint must say so.
    method ?? "",
    conditional ? "cond" : "",
    [...new Set(slugs)].sort().join(","),
  ].join("|");

/**
 * The fingerprints of the organization rules enforced now: one per network
 * target, narrowed the way the rule is (its vaults by slug). The same shape
 * `fingerprintOf` builds for an imported path, so a re-import of a document
 * applies nothing twice.
 */
const enforcedFingerprints = async (
  organizationId: string,
): Promise<Set<string>> => {
  const generation = await db.policyRuleV2.aggregate({
    where: { scope: "organization", organizationId, status: "published" },
    _max: { generation: true },
  });
  if (generation._max.generation === null) return new Set();
  const rules = await db.policyRuleV2.findMany({
    where: {
      scope: "organization",
      organizationId,
      status: "published",
      generation: generation._max.generation,
      enabled: true,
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
  const vaultIds = [...new Set(links.map((link) => link.vaultId))];
  const slugs = await vaultSlugsById(organizationId, vaultIds);

  const fingerprints = new Set<string>();
  for (const rule of rules) {
    const action: LearningAction =
      rule.action === "block" ? "deny" : rule.requireApproval ? "ask" : "allow";
    const ruleSlugs = [
      ...new Set(
        rule.identities.flatMap((one) =>
          (one.profileId ? (vaultsOfProfile.get(one.profileId) ?? []) : [])
            .map((id) => slugs.get(id))
            .flatMap((slug) => (slug ? [slug] : [])),
        ),
      ),
    ];
    for (const target of rule.targets) {
      if (target.kind !== "network" || target.hostPattern === null) continue;
      fingerprints.add(
        fingerprintOf(
          target.hostPattern,
          target.pathPattern ?? "*",
          {
            action,
            rateLimit:
              rule.rateLimit === null || rule.rateLimitWindow === null
                ? null
                : {
                    count: rule.rateLimit,
                    window: rule.rateLimitWindow as "minute" | "hour" | "day",
                  },
          },
          ruleSlugs,
          rule.requireApproval,
          {
            method: target.method,
            conditional: rule.conditions !== null,
          },
        ),
      );
    }
  }
  return fingerprints;
};

/**
 * Applies a learning document as organization rules. `dryRun` (the default)
 * reports what would happen and writes nothing. A path whose rule already
 * exists is `exists`; a path whose vault slug is unknown, whose control is
 * impossible (a limit on a deny) or whose rule the deployment refuses is
 * `invalid` with the reason — never applied partially or broadened.
 */
export const importLearnedPaths = async (
  auth: AuthContext,
  document: LearningImportDocument,
  { dryRun }: { dryRun: boolean },
): Promise<LearningImportAnswer> => {
  if (document.schema !== LEARNING_DOCUMENT_SCHEMA) {
    throw new ServiceError(
      "UNPROCESSABLE",
      "This file is not a OneCLI learning document.",
    );
  }
  if (document.paths.length === 0) {
    throw new ServiceError("UNPROCESSABLE", "The document carries no paths.");
  }
  if (document.paths.length > LEARNING_IMPORT_MAX) {
    throw new ServiceError("UNPROCESSABLE", IMPORT_LIMIT_REFUSED);
  }

  const wanted = new Set(
    document.paths.flatMap((path) => path.control.vaultSlugs),
  );
  const vaults = await db.workspace.findMany({
    where: { organizationId: auth.organizationId, slug: { in: [...wanted] } },
    select: { id: true, slug: true },
  });
  const idOfSlug = new Map(
    vaults.flatMap((vault) =>
      vault.slug === null ? [] : [[vault.slug, vault.id] as const],
    ),
  );
  const existing = await enforcedFingerprints(auth.organizationId);

  const entries: LearningImportOutcome[] = [];
  let created = 0;
  let skipped = 0;
  let invalid = 0;

  for (const [index, path] of document.paths.entries()) {
    const base = {
      index,
      host: path.host,
      pathPattern: path.pathPattern,
      action: path.control.action,
    };
    const requireApproval = path.control.action === "ask";

    if (path.control.action === "deny" && path.control.rateLimit !== null) {
      entries.push({ ...base, outcome: "invalid", reason: DENY_WITH_LIMIT });
      invalid += 1;
      continue;
    }
    if (path.control.vaultSlugs.length === 0) {
      entries.push({
        ...base,
        outcome: "invalid",
        reason:
          "A path must name at least one vault; an empty list would widen the rule.",
      });
      invalid += 1;
      continue;
    }
    const vaultSlugs = [...new Set(path.control.vaultSlugs)];
    const unknown = vaultSlugs.find((slug) => !idOfSlug.has(slug));
    if (unknown !== undefined) {
      entries.push({
        ...base,
        outcome: "invalid",
        reason: NOT_YOUR_SLUG(unknown),
      });
      invalid += 1;
      continue;
    }

    const fingerprint = fingerprintOf(
      path.host,
      path.pathPattern,
      path.control,
      vaultSlugs,
      requireApproval,
      { method: null, conditional: false },
    );
    if (existing.has(fingerprint)) {
      entries.push({ ...base, outcome: "exists" });
      skipped += 1;
      continue;
    }

    if (dryRun) {
      entries.push({ ...base, outcome: "create" });
      created += 1;
      continue;
    }

    const vaultIds = vaultSlugs.map((slug) => idOfSlug.get(slug) as string);
    try {
      const rule = await acceptLearnedPath(auth, {
        hostPattern: path.host,
        pathPattern: path.pathPattern,
        action: path.control.action === "deny" ? "block" : path.control.action,
        ...(path.control.rateLimit
          ? { rateLimit: path.control.rateLimit }
          : {}),
        vaultIds,
      });
      entries.push({ ...base, outcome: "create", ruleId: rule.id });
      created += 1;
      existing.add(fingerprint);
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
