import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { proofDatabaseUrl } from "../../testing/pg-proof.js";

/**
 * The learning read on REAL PostgreSQL: the log is fenced by the caller's
 * organization, the span is the span, patterns come from real rows with the
 * gateway's own matcher, and accepting a suggestion writes a rule the next
 * read sees governing that path — narrowed to the vault it was learned on.
 *
 * Env-gated like the other proof suites; see activity.pg.test.ts.
 */

const PROOF_URL = proofDatabaseUrl();
const P = "v2learn-";
const ORG = `${P}org`;
const OTHER_ORG = `${P}other-org`;
const OWNER = `${P}owner`;
const OTHER = `${P}other`;
const USERS = [OWNER, OTHER];
const V1 = `${P}v1`;
const V2 = `${P}v2`;
const OV = `${P}ov`;
const VAULTS = [V1, V2, OV];

type Db = typeof import("@onecli/db").db;
type Auth = import("../../providers/types.js").AuthContext;
let db: Db;
let learnedPathsFor: typeof import("../../services/learning/learning-service.js").learnedPathsFor;
let acceptLearnedPath: typeof import("../../services/learning/learning-service.js").acceptLearnedPath;

const owner: Auth = {
  userId: OWNER,
  userEmail: `${OWNER}@example.com`,
  organizationId: ORG,
};

/** One log row; a higher `n` is newer. */
let n = 0;
const log = (
  vault: string,
  path: string,
  over: {
    method?: string;
    decision?: string | null;
    createdAt?: Date;
    host?: string;
  } = {},
) => {
  n += 1;
  return {
    id: `${P}log-${String(n).padStart(3, "0")}`,
    workspaceId: vault,
    agentSessionId: `${P}session`,
    method: over.method ?? "GET",
    host: over.host ?? "api.example.com",
    path,
    provider: "example",
    status: 200,
    latencyMs: 12,
    injectionCount: 1,
    decision: over.decision ?? "allowed",
    serviceIds: [],
    createdAt: over.createdAt ?? new Date(),
  };
};

describe.skipIf(!PROOF_URL)("learning (real PostgreSQL)", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = PROOF_URL;
    process.env.OAUTH_STATE_SECRET = [
      "pg-proof-cursor-secret",
      "0123456789",
    ].join("-");
    ({ db } = await import("@onecli/db"));
    // The edition defaults (validator, gates, access check) a rule write
    // needs are installed by createApiApp; the app itself is not used here.
    const { createApiApp } = await import("../../app.js");
    createApiApp(
      { getSession: async () => null },
      {
        hooks: {
          accessCheck: {
            roleOf: async () => "owner",
            canUseVault: async () => true,
            anotherOwnerOf: async () => null,
            seesOrgRules: async () => true,
          },
          appFilter: { getAvailableProviders: async () => null },
        },
      },
    );
    ({ learnedPathsFor, acceptLearnedPath } =
      await import("../../services/learning/learning-service.js"));
  });

  const clean = async () => {
    await db.requestLog.deleteMany({
      where: { workspaceId: { in: VAULTS } },
    });
    await db.policyRuleV2.deleteMany({
      where: { organizationId: { in: [ORG, OTHER_ORG] } },
    });
    await db.workspace.deleteMany({ where: { id: { in: VAULTS } } });
    await db.auditLog.deleteMany({ where: { userId: { in: USERS } } });
    await db.organizationMember.deleteMany({
      where: { organizationId: { in: [ORG, OTHER_ORG] } },
    });
    await db.user.deleteMany({ where: { id: { in: USERS } } });
    await db.organization.deleteMany({
      where: { id: { in: [ORG, OTHER_ORG] } },
    });
  };

  beforeEach(async () => {
    await clean();
    const { vaultAccessProfileCreate } =
      await import("../../services/access-profile-service.js");
    for (const org of [ORG, OTHER_ORG]) {
      await db.organization.create({
        data: { id: org, name: org, slug: `${org}-slug` },
      });
    }
    for (const [user, org] of [
      [OWNER, ORG],
      [OTHER, OTHER_ORG],
    ] as const) {
      await db.user.create({
        data: {
          id: user,
          email: `${user}@example.com`,
          externalAuthId: `${user}-auth`,
        },
      });
      await db.organizationMember.create({
        data: {
          organizationId: org,
          userId: user,
          userEmail: `${user}@example.com`,
          role: "owner",
        },
      });
    }
    for (const [id, org] of [
      [V1, ORG],
      [V2, ORG],
      [OV, OTHER_ORG],
    ] as const) {
      await db.workspace.create({
        data: {
          id,
          name: id,
          organizationId: org,
          accessProfile: vaultAccessProfileCreate(org),
        },
      });
    }
    await db.agentSession.create({
      data: {
        id: `${P}session`,
        vault: {
          connect: { id_organizationId: { id: V1, organizationId: ORG } },
        },
        name: "learning proof",
        tokenId: `${P}token-id`,
        secretHash: `${P}secret-hash`,
        startedVia: "dashboard",
      },
    });
  });

  afterAll(clean);

  it("learns the caller's organization's log, and no other's", async () => {
    await db.requestLog.createMany({
      data: [
        log(V1, "/repos/1/issues"),
        log(V1, "/repos/2/issues"),
        log(V2, "/user"),
        // Another organization's vault: a suggestion it must not reach.
        log(OV, "/secrets/12345"),
      ],
    });
    const learned = await learnedPathsFor(owner, {});
    const patterns = learned.map((path) => path.pathPattern).sort();
    expect(patterns).toEqual(["/repos/*/issues", "/user"]);
    const repos = learned.find(
      (path) => path.pathPattern === "/repos/*/issues",
    );
    expect(repos).toMatchObject({
      host: "api.example.com",
      requests: 2,
      distinctPaths: 2,
    });
    expect(repos?.vaultIds).toEqual([V1]);
  });

  it("reads only the span asked for", async () => {
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    await db.requestLog.createMany({
      data: [log(V1, "/recent"), log(V1, "/old", { createdAt: old })],
    });
    const learned = await learnedPathsFor(owner, { days: 30 });
    expect(learned.map((path) => path.pathPattern)).toEqual(["/recent"]);
    const wider = await learnedPathsFor(owner, { days: 60 });
    expect(wider.map((path) => path.pathPattern).sort()).toEqual([
      "/old",
      "/recent",
    ]);
  });

  it("a suggestion accepted writes a rule that governs the path, narrowed to its vault", async () => {
    await db.requestLog.createMany({
      data: [
        log(V1, "/repos/1/issues"),
        log(V1, "/repos/2/issues", { host: "api.example.com" }),
      ],
    });
    const before = await learnedPathsFor(owner, {});
    expect(before[0]?.governedBy).toBeNull();

    const rule = await acceptLearnedPath(owner, {
      hostPattern: "api.example.com",
      pathPattern: "/repos/*/issues",
      action: "allow",
      vaultIds: [V1],
    });
    expect(rule.name).toContain("api.example.com/repos/*/issues");

    const after = await learnedPathsFor(owner, {});
    // The published snapshot is a fresh row (a new id, the same name): the
    // governor is read from what the gateway enforces, not the draft.
    expect(after[0]?.governedBy).toMatchObject({
      ruleName: rule.name,
      scope: "organization",
      action: "allow",
    });

    // The rule is narrowed to V1's access profile, and to no other vault.
    const identity = await db.policyRuleIdentity.findFirst({
      where: { ruleId: rule.id },
      select: { profileId: true },
    });
    const link = await db.accessProfileVault.findUnique({
      where: { vaultId: V1 },
      select: { profileId: true },
    });
    expect(identity?.profileId).toBe(link?.profileId);
  });

  it("refuses a suggestion accepted for another organization's vault", async () => {
    await expect(
      acceptLearnedPath(owner, {
        hostPattern: "api.example.com",
        pathPattern: "/secrets/*",
        action: "allow",
        vaultIds: [OV],
      }),
    ).rejects.toThrow();
  });
});
