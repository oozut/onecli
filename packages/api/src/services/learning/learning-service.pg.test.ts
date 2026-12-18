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
const V3 = `${P}v3`;
/** Many vaults, made by one test to prove no cap drops a workspace rule. */
const MANY = Array.from(
  { length: 25 },
  (_, i) => `${P}w${String(i + 1).padStart(2, "0")}`,
);
const VAULTS = [V1, V2, OV, V3, ...MANY];

type Db = typeof import("@onecli/db").db;
type Auth = import("../../providers/types.js").AuthContext;
let db: Db;
let learnedPathsFor: typeof import("../../services/learning/learning-service.js").learnedPathsFor;
let acceptLearnedPath: typeof import("../../services/learning/learning-service.js").acceptLearnedPath;
let exportLearnedPaths: typeof import("../../services/learning/learning-service.js").exportLearnedPaths;
let importLearnedPaths: typeof import("../../services/learning/learning-service.js").importLearnedPaths;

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
    serviceIds?: string[];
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
    serviceIds: over.serviceIds ?? [],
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
    ({
      learnedPathsFor,
      acceptLearnedPath,
      exportLearnedPaths,
      importLearnedPaths,
    } = await import("../../services/learning/learning-service.js"));
  });

  const clean = async () => {
    await db.requestLog.deleteMany({
      where: { workspaceId: { in: VAULTS } },
    });
    await db.policyRuleV2.deleteMany({
      where: {
        OR: [
          { organizationId: { in: [ORG, OTHER_ORG] } },
          { workspaceId: { in: VAULTS } },
        ],
      },
    });
    await db.workspace.deleteMany({ where: { id: { in: VAULTS } } });
    await db.secret.deleteMany({
      where: { id: { startsWith: P } },
    });
    await db.appConnection.deleteMany({
      where: { id: { startsWith: P } },
    });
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
          slug: id,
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

  it("names the services that carried the requests, as the caller names them", async () => {
    await db.secret.createMany({
      data: [
        {
          id: `${P}key-billing`,
          scope: "workspace",
          workspaceId: V1,
          organizationId: ORG,
          name: "Billing key",
          type: "generic",
          hostPattern: "api.example.com",
        },
        {
          id: `${P}key-ops`,
          scope: "workspace",
          workspaceId: V1,
          organizationId: ORG,
          name: "Ops key",
          type: "generic",
          hostPattern: "api.example.com",
        },
        {
          id: `${P}key-other-org`,
          scope: "workspace",
          workspaceId: OV,
          organizationId: OTHER_ORG,
          name: "Other org key",
          type: "generic",
          hostPattern: "api.example.com",
        },
      ],
    });
    await db.requestLog.createMany({
      data: [
        log(V1, "/billing/items", {
          serviceIds: [`${P}key-billing`, `${P}key-ops`],
        }),
        log(V1, "/billing/items", {
          serviceIds: [`${P}key-billing`, `${P}key-other-org`],
        }),
      ],
    });
    const learned = await learnedPathsFor(owner, {});
    const billing = learned.find(
      (path) => path.pathPattern === "/billing/items",
    );
    expect(billing?.serviceIds).toEqual([
      `${P}key-billing`,
      `${P}key-ops`,
      `${P}key-other-org`,
    ]);
    expect(billing?.services).toEqual([
      { id: `${P}key-billing`, name: "Billing key" },
      { id: `${P}key-ops`, name: "Ops key" },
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

  describe("export and import (real PostgreSQL)", () => {
    type LearningControl =
      import("../../services/learning/learning-service.js").LearningControl;

    const control = (over: Partial<LearningControl> = {}): LearningControl => ({
      action: "ask",
      rateLimit: null,
      vaultSlugs: [V1],
      ...over,
    });

    const path = (
      over: { pathPattern?: string; control?: LearningControl } = {},
    ) => ({
      host: "api.example.com",
      pathPattern: "/repos/*/issues",
      methods: ["GET"],
      requests: 3,
      distinctPaths: 1,
      examplePath: "/repos/1/issues",
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      results: {
        allowed: 3,
        blocked: 0,
        approval: 0,
        rateLimited: 0,
        unknown: 0,
      },
      control: control(),
      ...over,
    });

    const document = (paths: ReturnType<typeof path>[]) => ({
      schema: "onecli.learning/v1",
      exportedAt: new Date().toISOString(),
      paths,
      omitted: [],
    });

    it("exports the span as a document, naming the vaults by slug", async () => {
      await db.requestLog.createMany({
        data: [log(V1, "/repos/1/issues"), log(V1, "/repos/2/issues")],
      });
      const exported = await exportLearnedPaths(owner, {});
      expect(exported.schema).toBe("onecli.learning/v1");
      expect(exported.omitted).toEqual([]);
      const entry = exported.paths.find(
        (one) => one.pathPattern === "/repos/*/issues",
      );
      expect(entry?.control).toEqual({
        action: "ask",
        rateLimit: null,
        vaultSlugs: [V1],
      });
      expect(entry?.requests).toBe(2);
    });

    it("lists a path whose vault has no slug as omitted, never as org-wide", async () => {
      const { vaultAccessProfileCreate } =
        await import("../../services/access-profile-service.js");
      await db.workspace.create({
        data: {
          id: V3,
          name: "no slug",
          organizationId: ORG,
          accessProfile: vaultAccessProfileCreate(ORG),
        },
      });
      await db.requestLog.createMany({ data: [log(V3, "/private/1")] });
      const exported = await exportLearnedPaths(owner, {});
      expect(
        exported.omitted.find((one) => one.pathPattern === "/private/*/"),
      ).toMatchObject({ reason: "vault-without-slug" });
      expect(
        exported.paths.some((one) => one.pathPattern === "/private/*/"),
      ).toBe(false);
    });

    it("previews an import and writes nothing, then applies it once", async () => {
      const doc = document([path()]);
      const preview = await importLearnedPaths(owner, doc, { dryRun: true });
      expect(preview).toMatchObject({ dryRun: true, created: 1, invalid: 0 });
      expect(
        await db.policyRuleV2.count({ where: { organizationId: ORG } }),
      ).toBe(0);

      const applied = await importLearnedPaths(owner, doc, { dryRun: false });
      expect(applied).toMatchObject({ dryRun: false, created: 1, invalid: 0 });
      const rule = await db.policyRuleV2.findFirst({
        where: {
          organizationId: ORG,
          status: "published",
          enabled: true,
          isDefault: false,
        },
        include: { targets: true, identities: true },
      });
      expect(rule?.action).toBe("allow");
      expect(rule?.requireApproval).toBe(true);
      expect(rule?.targets[0]).toMatchObject({
        kind: "network",
        hostPattern: "api.example.com",
        pathPattern: "/repos/*/issues",
      });
      expect(rule?.identities).toHaveLength(1);

      // The same document again: its rule exists, so nothing is written.
      const again = await importLearnedPaths(owner, doc, { dryRun: false });
      expect(again).toMatchObject({ created: 0, skipped: 1, invalid: 0 });
      expect(
        await db.policyRuleV2.count({
          where: {
            organizationId: ORG,
            status: "published",
            isDefault: false,
          },
        }),
      ).toBe(1);
    });

    it("keeps a limit on an allow, and a limit on a deny", async () => {
      const limited = await importLearnedPaths(
        owner,
        document([
          path({
            pathPattern: "/limited",
            control: control({
              action: "allow",
              rateLimit: { count: 10, window: "hour" },
            }),
          }),
        ]),
        { dryRun: false },
      );
      expect(limited).toMatchObject({ created: 1, invalid: 0 });
      const rule = await db.policyRuleV2.findFirst({
        where: { organizationId: ORG, name: { contains: "/limited" } },
      });
      expect(rule?.rateLimit).toBe(10);
      expect(rule?.rateLimitWindow).toBe("hour");

      const refused = await importLearnedPaths(
        owner,
        document([
          path({
            pathPattern: "/never",
            control: control({
              action: "deny",
              rateLimit: { count: 5, window: "minute" },
            }),
          }),
        ]),
        { dryRun: false },
      );
      expect(refused).toMatchObject({ created: 1, invalid: 0 });
      const refusedRule = await db.policyRuleV2.findFirst({
        where: { organizationId: ORG, name: { contains: "/never" } },
      });
      expect(refusedRule?.rateLimit).toBe(5);
      expect(refusedRule?.rateLimitWindow).toBe("minute");
    });

    it("reads the batched workspace set exactly as the per-scope read", async () => {
      const { loadRulesForSimulation, loadWorkspaceRulesForSimulation } =
        await import("../../services/policy-simulate/load-rules.js");
      const { createPolicyRule } =
        await import("../../services/policy-service.js");
      for (const [vault, pattern] of [
        [V1, "/one"],
        [V2, "/two"],
      ] as const) {
        await createPolicyRule(
          { workspaceId: vault },
          {
            name: `Only ${pattern}`,
            action: "allow",
            targets: [
              {
                kind: "network",
                hostPattern: "api.example.com",
                pathPattern: pattern,
              },
            ],
          },
          OWNER,
        );
      }
      const batched = await loadWorkspaceRulesForSimulation(
        [V1, V2],
        "published",
      );
      const single = await loadRulesForSimulation(
        { scope: "workspace", workspaceId: V1 },
        "published",
      );
      expect(
        batched
          .filter((rule) => rule.workspaceId === V1)
          .map((rule) => rule.id),
      ).toEqual(single.map((rule) => rule.id));
      expect(batched.map((rule) => rule.name).sort()).toEqual([
        "Default Rule",
        "Default Rule",
        "Only /one",
        "Only /two",
      ]);
    });

    it("refuses an entry the rule model refutes, per entry, and writes none", async () => {
      const relative = path({ pathPattern: "repos" });
      const badHost = { ...path(), host: "*.example.*" };
      const hostWideDeny = path({
        pathPattern: "/*",
        control: control({ action: "deny" }),
      });
      const answer = await importLearnedPaths(
        owner,
        document([relative, badHost, hostWideDeny]),
        { dryRun: false },
      );
      expect(answer).toMatchObject({ created: 0, skipped: 0, invalid: 3 });
      expect(answer.entries.map((one) => one.reason)).toEqual([
        "A path pattern starts with /.",
        expect.stringContaining("literal domain"),
        "Blocking every path of a host needs the Rules screen.",
      ]);
      expect(
        await db.policyRuleV2.count({
          where: { organizationId: ORG, isDefault: false },
        }),
      ).toBe(0);
    });

    it("collapses repeated vault slugs, so a re-import creates nothing", async () => {
      const doc = document([
        path({ control: control({ vaultSlugs: [V1, V1] }) }),
      ]);
      const first = await importLearnedPaths(owner, doc, { dryRun: false });
      expect(first).toMatchObject({ created: 1, skipped: 0, invalid: 0 });
      const second = await importLearnedPaths(owner, doc, { dryRun: false });
      expect(second).toMatchObject({ created: 0, skipped: 1, invalid: 0 });
      expect(
        await db.policyRuleV2.count({
          where: { organizationId: ORG, status: "published", isDefault: false },
        }),
      ).toBe(1);
    });

    it("does not treat a method-narrowed rule as the same rule", async () => {
      const { createPolicyRule } =
        await import("../../services/policy-service.js");
      const { profileIdsOfVaults } =
        await import("../../services/rule-vault-identities.js");
      const profileIds = await profileIdsOfVaults(ORG, [V1]);
      await createPolicyRule(
        { organizationId: ORG },
        {
          name: "GET only",
          action: "allow",
          targets: [
            {
              kind: "network",
              hostPattern: "api.example.com",
              pathPattern: "/repos/*/issues",
              method: "GET",
            },
          ],
        },
        OWNER,
        undefined,
        { profileIds },
      );
      const preview = await importLearnedPaths(
        owner,
        document([path({ control: control({ action: "ask" }) })]),
        { dryRun: true },
      );
      expect(preview).toMatchObject({ created: 1, skipped: 0, invalid: 0 });
    });

    it("governs a path from a workspace rule on any vault, past twenty", async () => {
      const { vaultAccessProfileCreate } =
        await import("../../services/access-profile-service.js");
      const { createPolicyRule } =
        await import("../../services/policy-service.js");
      for (const [index, id] of MANY.entries()) {
        await db.workspace.create({
          data: {
            id,
            name: id,
            slug: id,
            organizationId: ORG,
            accessProfile: vaultAccessProfileCreate(ORG),
          },
        });
        // Newest first, so the last vault's row is the oldest read.
        await db.requestLog.createMany({
          data: [
            log(id, `/only/${1000 + index}`, {
              createdAt: new Date(Date.now() - index * 60_000),
            }),
          ],
        });
      }
      const last = MANY[MANY.length - 1] as string;
      await createPolicyRule(
        { workspaceId: last },
        {
          name: "Only on the last vault",
          action: "allow",
          targets: [
            {
              kind: "network",
              hostPattern: "api.example.com",
              pathPattern: "/only/*/",
            },
          ],
        },
        OWNER,
      );

      const learned = await learnedPathsFor(owner, {});
      expect(
        learned.find((path) => path.pathPattern === "/only/*/")?.governedBy,
      ).toMatchObject({
        scope: "workspace",
        ruleName: "Only on the last vault",
      });
    });

    it("refuses a path whose vault slug is not this organization's", async () => {
      const answer = await importLearnedPaths(
        owner,
        document([path({ control: control({ vaultSlugs: ["not-a-vault"] }) })]),
        { dryRun: false },
      );
      expect(answer.invalid).toBe(1);
      expect(answer.entries[0]?.reason).toContain("not-a-vault");
      expect(
        await db.policyRuleV2.count({ where: { organizationId: ORG } }),
      ).toBe(0);
    });
  });
});
