import { db } from "@onecli/db";
import type { AuthContext } from "../../providers";
import {
  AUDIT_ACTIONS,
  AUDIT_RESOURCES,
  AUDIT_SOURCE,
  withAuditTx,
} from "../audit-service";
import { loadRulesForSimulation } from "../policy-simulate/load-rules";
import { createPolicyRule, type PolicyScopeBase } from "../policy-service";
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

/** Vaults whose workspace rules are loaded (each is one query). */
const MAX_RULE_SCOPES = 20;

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
 * the workspace rules of each vault the log mentions. `loadRulesForSimulation`
 * is the same read the reflections use, so learning sees exactly what the
 * gateway sees — enabled, published, generation-pinned.
 */
const governedPaths = async (
  organizationId: string,
  vaultIds: readonly string[],
): Promise<GovernedPath[]> => {
  // The vault ids come from the rows this read already fenced (they are
  // vaults the caller can read), so the workspace scopes need no second
  // fence: no other vault's id can reach this list.
  const bases: PolicyScopeBase[] = [
    { scope: "organization", organizationId },
    ...vaultIds.slice(0, MAX_RULE_SCOPES).map((workspaceId) => ({
      scope: "workspace" as const,
      workspaceId,
    })),
  ];
  const rows = (
    await Promise.all(
      bases.map((base) => loadRulesForSimulation(base, "published")),
    )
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
  /** The vaults the rule is narrowed to; empty = the whole organization. */
  vaultIds?: string[];
  /** Otherwise named after the pattern it settles. */
  name?: string;
}

/** The name a suggestion is given when the person does not supply one. */
export const learnedRuleName = (
  input: Pick<AcceptLearnedPathInput, "hostPattern" | "pathPattern" | "action">,
): string => {
  const verb =
    input.action === "block"
      ? "Never"
      : input.action === "ask"
        ? "Ask for"
        : "Allow";
  const name = `${verb} ${input.hostPattern}${input.pathPattern}`;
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
