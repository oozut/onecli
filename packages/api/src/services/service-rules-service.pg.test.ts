import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { proofDatabaseUrl } from "../testing/pg-proof.js";

/**
 * A service's rules on REAL PostgreSQL: the matching of organization rules to
 * a service's hosts/paths and to targets naming the key or the connection,
 * the vault fence, the rule book export and its import (dry run first, then
 * create once, skip on re-import, refuse targets that do not meet the
 * service's hosts).
 *
 * Env-gated like the other proof suites; see activity.pg.test.ts.
 */

const PROOF_URL = proofDatabaseUrl();
const P = "svcrule-";
const ORG = `${P}org`;
const OTHER_ORG = `${P}other-org`;
const OWNER = `${P}owner`;
const OTHER = `${P}other`;
const USERS = [OWNER, OTHER];
const V1 = `${P}v1`;
const V2 = `${P}v2`;
const OV = `${P}ov`;
const VAULTS = [V1, V2, OV];
const KEY = `${P}key`;
const NARROW_KEY = `${P}narrow-key`;
const CONN = `${P}conn`;

type Db = typeof import("@onecli/db").db;
type Auth = import("../providers/types.js").AuthContext;
let db: Db;
let listServiceRules: typeof import("./service-rules-service.js").listServiceRules;
let exportServiceRules: typeof import("./service-rules-service.js").exportServiceRules;
let importServiceRules: typeof import("./service-rules-service.js").importServiceRules;
let createPolicyRule: typeof import("./policy-service.js").createPolicyRule;
let updatePolicyRule: typeof import("./policy-service.js").updatePolicyRule;
let profileIdsOfVaults: typeof import("./rule-vault-identities.js").profileIdsOfVaults;
type TargetInput = import("../validations/policy.js").PolicyTargetInput;
type CreateInput = Parameters<typeof createPolicyRule>[1];

const owner: Auth = {
  userId: OWNER,
  userEmail: `${OWNER}@example.com`,
  organizationId: ORG,
};

const doc = (
  rules: {
    name?: string | null;
    enabled?: boolean;
    control: {
      action: "allow" | "ask" | "deny";
      rateLimit: { count: number; window: "minute" | "hour" | "day" } | null;
    };
    targets: {
      hostPattern: string;
      pathPattern: string | null;
      method: string | null;
    }[];
  }[],
) => ({
  openapi: "3.1.0",
  info: {
    title: "OneCLI rule book: GitHub key",
    version: "1.0.0",
    description: "Endpoint rules for one OneCLI service.",
  },
  paths: {},
  "x-onecli-rule-book": {
    schema: "onecli.service-rules/v2",
    exportedAt: new Date().toISOString(),
    service: { name: "GitHub key", kind: "api_key", hosts: ["api.github.com"] },
    rules: rules.map((one) => ({
      name: one.name ?? null,
      enabled: one.enabled ?? true,
      control: one.control,
      targets: one.targets,
    })),
  },
});

const legacyDoc = (
  rules: {
    name?: string | null;
    control: {
      action: "allow" | "ask" | "deny";
      rateLimit: { count: number; window: "minute" | "hour" | "day" } | null;
    };
    targets: {
      hostPattern: string;
      pathPattern: string | null;
      method: string | null;
    }[];
  }[],
) => ({
  schema: "onecli.service-rules/v1",
  exportedAt: new Date().toISOString(),
  service: { name: "GitHub key", kind: "api_key", hosts: ["api.github.com"] },
  rules,
});

describe.skipIf(!PROOF_URL)("service rules (real PostgreSQL)", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = PROOF_URL;
    process.env.OAUTH_STATE_SECRET = [
      "pg-proof-cursor-secret",
      "0123456789",
    ].join("-");
    ({ db } = await import("@onecli/db"));
    const { createApiApp } = await import("../app.js");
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
    ({ listServiceRules, exportServiceRules, importServiceRules } =
      await import("./service-rules-service.js"));
    ({ createPolicyRule, updatePolicyRule } =
      await import("./policy-service.js"));
    ({ profileIdsOfVaults } = await import("./rule-vault-identities.js"));
  });

  const clean = async () => {
    await db.policyRuleV2.deleteMany({
      where: {
        OR: [
          { organizationId: { in: [ORG, OTHER_ORG] } },
          { workspaceId: { in: VAULTS } },
        ],
      },
    });
    await db.secret.deleteMany({ where: { id: { in: [KEY, NARROW_KEY] } } });
    await db.appConnection.deleteMany({ where: { id: CONN } });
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
      await import("./access-profile-service.js");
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
    await db.secret.create({
      data: {
        id: KEY,
        scope: "workspace",
        workspaceId: V1,
        name: "GitHub key",
        type: "generic",
        hostPattern: "api.github.com",
      },
    });
    await db.appConnection.create({
      data: {
        id: CONN,
        scope: "workspace",
        workspaceId: V1,
        provider: "github",
      },
    });
  });

  afterAll(clean);

  const rule = async (
    name: string,
    targets: TargetInput[],
    options: {
      vaultIds?: string[];
      action?: "allow" | "block";
      requireApproval?: boolean;
      enabled?: boolean;
      conditions?: CreateInput["conditions"];
      identities?: CreateInput["identities"];
    } = {},
  ) => {
    const profileIds = await profileIdsOfVaults(ORG, options.vaultIds ?? []);
    return createPolicyRule(
      { organizationId: ORG },
      {
        name,
        action: options.action ?? "allow",
        ...(options.requireApproval ? { requireApproval: true } : {}),
        ...(options.enabled !== undefined ? { enabled: options.enabled } : {}),
        ...(options.conditions !== undefined
          ? { conditions: options.conditions }
          : {}),
        ...(options.identities !== undefined
          ? { identities: options.identities }
          : {}),
        targets,
      },
      OWNER,
      undefined,
      { profileIds },
    );
  };

  it("matches rules by host and path, by key, and leaves other vaults out", async () => {
    await rule("Network matching", [
      {
        kind: "network",
        hostPattern: "api.github.com",
        pathPattern: "/repos/*/issues",
      },
    ]);
    await rule("Network elsewhere", [
      { kind: "network", hostPattern: "api.stripe.com" },
    ]);
    await rule(
      "Network for the other vault",
      [
        {
          kind: "network",
          hostPattern: "api.github.com",
          pathPattern: "/repos/*/issues",
        },
      ],
      { vaultIds: [V2] },
    );
    await rule("Key target", [{ kind: "secret", secretScope: "workspace" }]);

    const listed = await listServiceRules(owner, KEY);
    expect(listed.service).toMatchObject({
      id: KEY,
      kind: "api_key",
      vaultId: V1,
      hosts: ["api.github.com"],
    });
    expect(listed.rules.map((one) => one.name).sort()).toEqual([
      "Key target",
      "Network matching",
    ]);
    const network = listed.rules.find((one) => one.name === "Network matching");
    const key = listed.rules.find((one) => one.name === "Key target");
    expect(key?.targets[0]).toMatchObject({
      kind: "secret",
      label: "Every key",
    });
    expect(network?.targets[0]).toMatchObject({
      kind: "network",
      hostPattern: "api.github.com",
      pathPattern: "/repos/*/issues",
    });
  });

  it("matches a rule whose stored host pattern carries an explicit port", async () => {
    await rule("Port host rule", [
      {
        kind: "network",
        hostPattern: "api.github.com:443",
        pathPattern: "/repos/*/issues",
      },
    ]);

    const listed = await listServiceRules(owner, KEY);
    expect(listed.rules.map((one) => one.name)).toEqual(["Port host rule"]);
    expect(listed.rules[0]?.targets[0]).toMatchObject({
      kind: "network",
      hostPattern: "api.github.com:443",
      pathPattern: "/repos/*/issues",
    });
  });

  it("matches an app service by its provider, and leaves a key rule out", async () => {
    await rule("App target", [
      { kind: "app", provider: "github", tools: ["list_issues"] },
    ]);
    await rule("Other app target", [
      { kind: "app", provider: "stripe", tools: [] },
    ]);
    await rule("Key target", [{ kind: "secret", secretScope: "workspace" }]);

    const listed = await listServiceRules(owner, CONN);
    expect(listed.service.kind).toBe("app");
    expect(listed.rules.map((one) => one.name).sort()).toEqual(["App target"]);
    expect(listed.rules[0]?.targets[0]).toMatchObject({
      kind: "app",
      label: "github tools: list_issues",
    });
  });

  it("lists and imports a wildcard path overlapping the key's narrowed path", async () => {
    await db.secret.create({
      data: {
        id: NARROW_KEY,
        scope: "workspace",
        workspaceId: V1,
        name: "Narrowed key",
        type: "generic",
        hostPattern: "api.github.com",
        pathPattern: "/repos/acme/*",
      },
    });
    await rule("Ask nested issues", [
      {
        kind: "network",
        hostPattern: "api.github.com",
        pathPattern: "/repos/*/issues",
      },
    ]);

    const listed = await listServiceRules(owner, NARROW_KEY);
    expect(listed.rules.map((one) => one.name)).toEqual(["Ask nested issues"]);

    const answer = await importServiceRules(
      owner,
      NARROW_KEY,
      doc([
        {
          name: "Allow comments",
          control: { action: "allow", rateLimit: null },
          targets: [
            {
              hostPattern: "api.github.com",
              pathPattern: "/repos/*/comments",
              method: null,
            },
          ],
        },
      ]),
      { dryRun: false },
    );
    expect(answer).toMatchObject({ created: 1, skipped: 0, invalid: 0 });
  });

  it("shows conditions and scope, and carries them through export and import", async () => {
    await rule(
      "Conditional issues",
      [
        {
          kind: "network",
          hostPattern: "api.github.com",
          pathPattern: "/repos/*/issues",
        },
      ],
      {
        requireApproval: true,
        conditions: [{ target: "body", operator: "contains", value: "urgent" }],
        identities: [{ type: "user", id: OWNER }],
      },
    );
    const listed = await listServiceRules(owner, KEY);
    const shown = listed.rules.find((one) => one.name === "Conditional issues");
    expect(shown?.conditions).toEqual([
      { target: "body", operator: "contains", text: "urgent" },
    ]);
    expect(shown?.identities).toEqual([{ type: "user", id: OWNER }]);

    const book = await exportServiceRules(owner, KEY);
    const exportedRule = book["x-onecli-rule-book"].rules.find(
      (one) => one.name === "Conditional issues",
    );
    expect(exportedRule).toBeDefined();
    if (exportedRule === undefined) return;
    expect(exportedRule.conditions).toEqual([
      { target: "body", operator: "contains", text: "urgent" },
    ]);
    expect(exportedRule.identities).toEqual([{ type: "user", id: OWNER }]);
    expect(book.paths["/repos/*/issues"]?.["x-onecli-rules"]).toMatchObject([
      {
        name: "Conditional issues",
        conditions: [{ target: "body", operator: "contains", text: "urgent" }],
        identities: [{ type: "user", id: OWNER }],
      },
    ]);

    const same = await importServiceRules(
      owner,
      KEY,
      {
        openapi: book.openapi,
        info: book.info,
        paths: book.paths,
        "x-onecli-rule-book": {
          ...book["x-onecli-rule-book"],
          rules: [exportedRule],
        },
      },
      { dryRun: false },
    );
    expect(same).toMatchObject({ created: 0, skipped: 1, invalid: 0 });

    const different = await importServiceRules(
      owner,
      KEY,
      {
        openapi: book.openapi,
        info: book.info,
        paths: book.paths,
        "x-onecli-rule-book": {
          ...book["x-onecli-rule-book"],
          rules: [
            {
              ...exportedRule,
              name: "Conditional issues slow",
              conditions: [
                { target: "body", operator: "contains", text: "slow" },
              ],
            },
          ],
        },
      },
      { dryRun: false },
    );
    expect(different).toMatchObject({ created: 1, skipped: 0, invalid: 0 });
    const made = await db.policyRuleV2.findFirst({
      where: {
        organizationId: ORG,
        name: "Conditional issues slow",
        status: "draft",
      },
      include: { identities: true },
    });
    expect(made?.conditions).toEqual([
      { target: "body", operator: "contains", value: "slow" },
    ]);
    expect(
      made?.identities.flatMap((one) => (one.userId ? [one.userId] : [])),
    ).toEqual([OWNER]);
  });

  it("exports the path rules with their levels", async () => {
    await rule(
      "Ask issues",
      [
        {
          kind: "network",
          hostPattern: "api.github.com",
          pathPattern: "/repos/*/issues",
        },
      ],
      { requireApproval: true },
    );
    await rule(
      "Never pulls",
      [
        {
          kind: "network",
          hostPattern: "api.github.com",
          pathPattern: "/pulls/*",
        },
      ],
      { action: "block" },
    );
    await rule("Key target", [{ kind: "secret", secretScope: "workspace" }]);

    const book = await exportServiceRules(owner, KEY);
    expect(book.openapi).toBe("3.1.0");
    const extension = book["x-onecli-rule-book"];
    expect(extension.schema).toBe("onecli.service-rules/v2");
    expect(extension.service).toMatchObject({
      name: "GitHub key",
      kind: "api_key",
    });
    expect(extension.rules.map((one) => one.name).sort()).toEqual([
      "Ask issues",
      "Never pulls",
    ]);
    expect(
      extension.rules.find((one) => one.name === "Ask issues"),
    ).toMatchObject({
      enabled: true,
      control: { action: "ask", rateLimit: null },
    });
    expect(
      extension.rules.find((one) => one.name === "Never pulls")?.control,
    ).toEqual({ action: "deny", rateLimit: null });
    expect(Object.keys(book.paths).sort()).toEqual([
      "/pulls/*",
      "/repos/*/issues",
    ]);
    expect(book.paths["/repos/*/issues"]?.["x-onecli-rules"]).toMatchObject([
      {
        name: "Ask issues",
        enabled: true,
        hostPattern: "api.github.com",
        pathPattern: "/repos/*/issues",
      },
    ]);
  });

  it("keeps a switched-off rule off through export and import", async () => {
    const off = {
      name: "Off diffs",
      enabled: false,
      control: { action: "ask" as const, rateLimit: null },
      targets: [
        {
          hostPattern: "api.github.com",
          pathPattern: "/repos/*/diffs",
          method: null,
        },
      ],
    };
    const answer = await importServiceRules(owner, KEY, doc([off]), {
      dryRun: false,
    });
    expect(answer).toMatchObject({ created: 1, skipped: 0, invalid: 0 });
    const made = await db.policyRuleV2.findFirst({
      where: { organizationId: ORG, name: "Off diffs", status: "draft" },
    });
    expect(made?.enabled).toBe(false);

    const book = await exportServiceRules(owner, KEY);
    expect(
      book["x-onecli-rule-book"].rules.find((one) => one.name === "Off diffs")
        ?.enabled,
    ).toBe(false);

    const again = await importServiceRules(owner, KEY, doc([off]), {
      dryRun: false,
    });
    expect(again).toMatchObject({ created: 0, skipped: 1, invalid: 0 });

    const active = await importServiceRules(
      owner,
      KEY,
      doc([{ ...off, enabled: true }]),
      { dryRun: false },
    );
    expect(active).toMatchObject({ created: 1, skipped: 0, invalid: 0 });
    const rows = await db.policyRuleV2.findMany({
      where: { organizationId: ORG, name: "Off diffs", status: "draft" },
      select: { enabled: true },
    });
    expect(rows.map((one) => one.enabled).sort()).toEqual([false, true]);
  });

  it("round-trips a rule carrying more targets than a small key limit", async () => {
    const targets = Array.from({ length: 25 }, (_, index) => ({
      kind: "network" as const,
      hostPattern: "api.github.com",
      pathPattern: `/many/${String(index)}`,
    }));
    await rule("Many paths", targets);
    const exported = await exportServiceRules(owner, KEY);
    expect(exported["x-onecli-rule-book"].rules[0]?.targets).toHaveLength(25);
    await db.policyRuleV2.deleteMany({ where: { organizationId: ORG } });
    const preview = await importServiceRules(owner, KEY, exported, {
      dryRun: true,
    });
    expect(preview).toMatchObject({ created: 1, skipped: 0, invalid: 0 });
  });

  it("still imports a legacy flat v1 rule book", async () => {
    const answer = await importServiceRules(
      owner,
      KEY,
      legacyDoc([
        {
          name: "Legacy issues",
          control: { action: "allow", rateLimit: null },
          targets: [
            {
              hostPattern: "api.github.com",
              pathPattern: "/repos/*/issues",
              method: null,
            },
          ],
        },
      ]),
      { dryRun: false },
    );
    expect(answer).toMatchObject({ created: 1, skipped: 0, invalid: 0 });
    const made = await db.policyRuleV2.findFirst({
      where: {
        organizationId: ORG,
        name: "Legacy issues",
        status: "draft",
      },
    });
    expect(made?.enabled).toBe(true);
  });

  it("imports a rule book once, narrowed to the service's vault", async () => {
    const book = doc([
      {
        name: "Ask issues",
        control: { action: "ask", rateLimit: null },
        targets: [
          {
            hostPattern: "api.github.com",
            pathPattern: "/repos/*/issues",
            method: null,
          },
        ],
      },
    ]);
    const preview = await importServiceRules(owner, KEY, book, {
      dryRun: true,
    });
    expect(preview).toMatchObject({ dryRun: true, created: 1, invalid: 0 });
    expect(
      await db.policyRuleV2.count({ where: { organizationId: ORG } }),
    ).toBe(0);

    const applied = await importServiceRules(owner, KEY, book, {
      dryRun: false,
    });
    expect(applied).toMatchObject({ created: 1, skipped: 0, invalid: 0 });
    const made = await db.policyRuleV2.findFirst({
      where: { organizationId: ORG, status: "published", isDefault: false },
      include: { targets: true, identities: true },
    });
    expect(made?.name).toBe("Ask issues");
    expect(made?.requireApproval).toBe(true);
    expect(made?.targets[0]).toMatchObject({
      kind: "network",
      hostPattern: "api.github.com",
      pathPattern: "/repos/*/issues",
    });
    expect(made?.identities).toHaveLength(1);

    const again = await importServiceRules(owner, KEY, book, {
      dryRun: false,
    });
    expect(again).toMatchObject({ created: 0, skipped: 1, invalid: 0 });
  });

  it("previews duplicate rules the same way it applies them", async () => {
    const target = {
      hostPattern: "api.github.com",
      pathPattern: "/repos/*/issues",
      method: null,
    };
    const book = doc([
      {
        name: "Ask issues",
        control: { action: "ask", rateLimit: null },
        targets: [target],
      },
      {
        name: "Ask issues again",
        control: { action: "ask", rateLimit: null },
        targets: [target],
      },
    ]);
    const preview = await importServiceRules(owner, KEY, book, {
      dryRun: true,
    });
    expect(preview).toMatchObject({ created: 1, skipped: 1, invalid: 0 });
    expect(preview.entries.map((one) => one.outcome)).toEqual([
      "create",
      "exists",
    ]);
    expect(
      await db.policyRuleV2.count({ where: { organizationId: ORG } }),
    ).toBe(0);

    const applied = await importServiceRules(owner, KEY, book, {
      dryRun: false,
    });
    expect(applied).toMatchObject({ created: 1, skipped: 1, invalid: 0 });
    expect(applied.entries.map((one) => one.outcome)).toEqual([
      "create",
      "exists",
    ]);
  });

  it("accepts path patterns starting with *, including the any-path pattern", async () => {
    await rule("Any path", [
      { kind: "network", hostPattern: "api.github.com", pathPattern: "*" },
    ]);
    await rule("Star-start path", [
      {
        kind: "network",
        hostPattern: "api.github.com",
        pathPattern: "*/repos/*",
      },
    ]);

    const book = await exportServiceRules(owner, KEY);
    const extension = book["x-onecli-rule-book"];
    expect(
      extension.rules.find((one) => one.name === "Any path")?.targets[0]
        ?.pathPattern,
    ).toBe("*");
    expect(
      extension.rules.find((one) => one.name === "Star-start path")?.targets[0]
        ?.pathPattern,
    ).toBe("*/repos/*");
    expect(Object.keys(book.paths).sort()).toEqual([
      "/*/repos/*",
      "/{anyPath}",
    ]);

    const again = await importServiceRules(owner, KEY, book, {
      dryRun: false,
    });
    expect(again).toMatchObject({ created: 0, skipped: 2, invalid: 0 });

    const added = await importServiceRules(
      owner,
      KEY,
      doc([
        {
          name: "New star path",
          control: { action: "allow", rateLimit: null },
          targets: [
            {
              hostPattern: "api.github.com",
              pathPattern: "*/issues/*",
              method: null,
            },
          ],
        },
      ]),
      { dryRun: false },
    );
    expect(added).toMatchObject({ created: 1, skipped: 0, invalid: 0 });
    const made = await db.policyRuleV2.findFirst({
      where: {
        organizationId: ORG,
        name: "New star path",
        status: "draft",
      },
      include: { targets: true },
    });
    expect(made?.targets[0]?.pathPattern).toBe("*/issues/*");
  });

  it("keeps a rate limit on a refused rule through import, export and level changes", async () => {
    const target = {
      hostPattern: "api.github.com",
      pathPattern: "/repos/*/issues",
      method: null,
    };
    const imported = await importServiceRules(
      owner,
      KEY,
      doc([
        {
          name: "Refuse limited",
          control: {
            action: "deny",
            rateLimit: { count: 5, window: "minute" },
          },
          targets: [target],
        },
      ]),
      { dryRun: false },
    );
    expect(imported).toMatchObject({ created: 1, skipped: 0, invalid: 0 });
    const listed = await listServiceRules(owner, KEY);
    expect(
      listed.rules.find((one) => one.name === "Refuse limited"),
    ).toMatchObject({
      action: "block",
      rateLimit: 5,
      rateLimitWindow: "minute",
    });

    const book = await exportServiceRules(owner, KEY);
    expect(
      book["x-onecli-rule-book"].rules.find(
        (one) => one.name === "Refuse limited",
      )?.control,
    ).toEqual({
      action: "deny",
      rateLimit: { count: 5, window: "minute" },
    });
    const again = await importServiceRules(owner, KEY, book, {
      dryRun: false,
    });
    expect(again).toMatchObject({ created: 0, skipped: 1, invalid: 0 });

    const draft = await db.policyRuleV2.findFirstOrThrow({
      where: {
        organizationId: ORG,
        name: "Refuse limited",
        status: "draft",
      },
    });
    await updatePolicyRule(
      { organizationId: ORG },
      draft.id,
      { action: "allow", requireApproval: false },
      OWNER,
    );
    const allowed = await db.policyRuleV2.findUniqueOrThrow({
      where: { id: draft.id },
      select: { action: true, rateLimit: true, rateLimitWindow: true },
    });
    expect(allowed).toEqual({
      action: "allow",
      rateLimit: 5,
      rateLimitWindow: "minute",
    });
    await updatePolicyRule(
      { organizationId: ORG },
      draft.id,
      { action: "block", requireApproval: false },
      OWNER,
    );
    const blocked = await db.policyRuleV2.findUniqueOrThrow({
      where: { id: draft.id },
      select: { action: true, rateLimit: true, rateLimitWindow: true },
    });
    expect(blocked).toEqual({
      action: "block",
      rateLimit: 5,
      rateLimitWindow: "minute",
    });
  });

  it("refuses a target that does not meet the service, and an unknown method", async () => {
    const answer = await importServiceRules(
      owner,
      KEY,
      doc([
        {
          name: "Elsewhere",
          control: { action: "allow", rateLimit: null },
          targets: [
            {
              hostPattern: "api.stripe.com",
              pathPattern: null,
              method: null,
            },
          ],
        },
        {
          name: "Bad method",
          control: { action: "allow", rateLimit: null },
          targets: [
            {
              hostPattern: "api.github.com",
              pathPattern: "/x",
              method: "FETCH",
            },
          ],
        },
      ]),
      { dryRun: false },
    );
    expect(answer).toMatchObject({ created: 0, skipped: 0, invalid: 2 });
    expect(answer.entries[0]?.reason).toContain("does not match any host");
    expect(answer.entries[1]?.reason).toContain("Unknown method");
    expect(
      await db.policyRuleV2.count({
        where: { organizationId: ORG, isDefault: false },
      }),
    ).toBe(0);
  });
});
