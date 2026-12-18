import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hono } from "hono";
import type { ApiEnv } from "../../types";

// Route-level tests for `/v2/org/learning`: the admin gate, the query and
// body validation, and the wire shape (instants answered as ISO strings).
// The learning service is mocked; its own reads are a separate concern.

const ORG_KEY = await vi.hoisted(async () => {
  const { installTestCapabilities } =
    await import("../../testing/build-capabilities");
  installTestCapabilities(true);
  process.env.SECRET_ENCRYPTION_KEY = "test-secret";
  process.env.OAUTH_STATE_SECRET = "test-secret";
  process.env.CREDENTIAL_PEPPER_SECRET = [
    "unit-credential-pepper",
    "0123456789abcdef",
  ].join("-");
  const { oldKeyToken } = await import("../../testing/old-key");
  return oldKeyToken("41", "organization");
});

const store = vi.hoisted(() => ({
  members: [] as { organizationId: string; userId: string; role: string }[],
}));

vi.mock("@onecli/db", async () => {
  const { auditRawAsCreate, mockTransaction } =
    await import("../../testing/audit-raw-mock");
  const { mockedOldKeys } = await import("../../testing/old-key-mock");
  const mock = {
    Prisma: {},
    db: {
      managingKey: mockedOldKeys([
        {
          key: ORG_KEY,
          userId: "user-1",
          organizationId: "org-1",
          workspaceId: null,
        },
      ]),
      user: {
        findUnique: async () => ({ email: "admin@example.com" }),
      },
      organizationMember: {
        findFirst: async ({
          where,
        }: {
          where: { organizationId: string; userId: string };
        }) => {
          const member = store.members.find(
            (m) =>
              m.organizationId === where.organizationId &&
              m.userId === where.userId,
          );
          return member ? { userId: member.userId } : null;
        },
        findUnique: async ({
          where,
        }: {
          where: {
            organizationId_userId: { organizationId: string; userId: string };
          };
        }) => {
          const { organizationId, userId } = where.organizationId_userId;
          return (
            store.members.find(
              (m) => m.organizationId === organizationId && m.userId === userId,
            ) ?? null
          );
        },
      },
      auditLog: { create: async () => ({}) },
    },
  };
  const db = (mock as { db: Record<string, unknown> }).db;
  db.$executeRaw ??= auditRawAsCreate(async () => ({}));
  db.$transaction ??= mockTransaction(() => db);
  return mock;
});

const calls = vi.hoisted(() => ({
  accepted: [] as unknown[],
  imports: [] as { document: unknown; dryRun: boolean }[],
}));

const learned = {
  key: "api.example.com /repos/*/issues",
  host: "api.example.com",
  pathPattern: "/repos/*/issues",
  methods: ["GET"],
  requests: 12,
  distinctPaths: 4,
  examplePath: "/repos/1/issues",
  vaultIds: ["v1"],
  serviceIds: ["key-1"],
  services: [{ id: "key-1", name: "Billing key" }],
  firstSeenAt: new Date("2026-01-01T00:00:00Z"),
  lastSeenAt: new Date("2026-01-02T00:00:00Z"),
  results: { allowed: 12, blocked: 0, approval: 0, rateLimited: 0, unknown: 0 },
  governedBy: null,
};

const exported = {
  schema: "onecli.learning/v1",
  exportedAt: new Date("2026-01-03T00:00:00Z"),
  paths: [
    {
      host: "api.example.com",
      pathPattern: "/repos/*/issues",
      methods: ["GET"],
      requests: 12,
      distinctPaths: 4,
      examplePath: "/repos/1/issues",
      firstSeenAt: new Date("2026-01-01T00:00:00Z"),
      lastSeenAt: new Date("2026-01-02T00:00:00Z"),
      results: {
        allowed: 12,
        blocked: 0,
        approval: 0,
        rateLimited: 0,
        unknown: 0,
      },
      control: {
        action: "ask" as const,
        rateLimit: null,
        vaultSlugs: ["prod"],
      },
    },
  ],
  omitted: [],
};

vi.mock("../../services/learning/learning-service", () => ({
  LEARNING_DEFAULT_DAYS: 30,
  LEARNING_MAX_DAYS: 90,
  LEARNING_DOCUMENT_SCHEMA: "onecli.learning/v1",
  LEARNING_IMPORT_MAX: 200,
  learnedPathsFor: async () => [learned],
  acceptLearnedPath: async (_auth: unknown, input: unknown) => {
    calls.accepted.push(input);
    return {
      id: "rule-1",
      name: "Allow api.example.com/repos/*/issues",
      action: "allow",
      requireApproval: false,
    };
  },
  exportLearnedPaths: async () => exported,
  importLearnedPaths: async (
    _auth: unknown,
    document: unknown,
    { dryRun }: { dryRun: boolean },
  ) => {
    calls.imports.push({ document, dryRun });
    return {
      dryRun,
      entries: [
        {
          index: 0,
          host: "api.example.com",
          pathPattern: "/repos/*/issues",
          action: "ask",
          outcome: "create",
        },
      ],
      created: 1,
      skipped: 0,
      invalid: 0,
    };
  },
}));

import { createApiApp } from "../../app";
import { membershipAccessCheck } from "../../testing/membership-access-check";

const nullSession = { getSession: async () => null };

let app: Hono<ApiEnv>;
beforeAll(() => {
  app = createApiApp(nullSession, { accessCheck: membershipAccessCheck });
});

const authed = { headers: { Authorization: `Bearer ${ORG_KEY}` } };

const post = (path: string, body: unknown) => ({
  headers: {
    ...authed.headers,
    "Content-Type": "application/json",
  },
  method: "POST",
  body: JSON.stringify(body),
});

beforeEach(() => {
  store.members = [
    { organizationId: "org-1", userId: "user-1", role: "admin" },
  ];
  calls.accepted = [];
  calls.imports = [];
});

describe("GET /v2/org/learning/paths", () => {
  it("answers the learned paths with instants as ISO strings", async () => {
    const res = await app.request("/v2/org/learning/paths", authed);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        lastSeenAt: string;
        pathPattern: string;
        services: { id: string; name: string }[];
      }[];
    };
    expect(body.data[0]?.pathPattern).toBe("/repos/*/issues");
    expect(body.data[0]?.lastSeenAt).toBe("2026-01-02T00:00:00.000Z");
    expect(body.data[0]?.services).toEqual([
      { id: "key-1", name: "Billing key" },
    ]);
  });

  it("takes a vault, and a span up to 90 days", async () => {
    const ok = await app.request(
      "/v2/org/learning/paths?vault=v1&days=90",
      authed,
    );
    expect(ok.status).toBe(200);
    const tooLong = await app.request("/v2/org/learning/paths?days=91", authed);
    expect(tooLong.status).toBe(422);
    const zero = await app.request("/v2/org/learning/paths?days=0", authed);
    expect(zero.status).toBe(422);
  });

  it("401s without credentials", async () => {
    const res = await app.request("/v2/org/learning/paths");
    expect(res.status).toBe(401);
  });

  it("401s a member whose role is below admin", async () => {
    store.members = [
      { organizationId: "org-1", userId: "user-1", role: "member" },
    ];
    const res = await app.request("/v2/org/learning/paths", authed);
    expect(res.status).toBe(401);
  });
});

describe("POST /v2/org/learning/rules", () => {
  it("writes a rule from the path and answers it", async () => {
    const res = await app.request(
      "/v2/org/learning/rules",
      post("/v2/org/learning/rules", {
        hostPattern: "api.example.com",
        pathPattern: "/repos/*/issues",
        action: "allow",
        vaultIds: ["v1"],
      }),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      id: "rule-1",
      action: "allow",
      requireApproval: false,
    });
    expect(calls.accepted[0]).toMatchObject({
      hostPattern: "api.example.com",
      pathPattern: "/repos/*/issues",
      action: "allow",
      vaultIds: ["v1"],
    });
  });

  it("422s a body with no path, or a relative one", async () => {
    for (const body of [
      { hostPattern: "api.example.com", action: "allow" },
      { hostPattern: "api.example.com", pathPattern: "repos", action: "allow" },
    ]) {
      const res = await app.request(
        "/v2/org/learning/rules",
        post("/v2/org/learning/rules", body),
      );
      expect(res.status).toBe(422);
    }
  });

  it("422s a host pattern the matcher cannot honour", async () => {
    const res = await app.request(
      "/v2/org/learning/rules",
      post("/v2/org/learning/rules", {
        hostPattern: "*.example.*",
        pathPattern: "/repos",
        action: "allow",
      }),
    );
    expect(res.status).toBe(422);
  });

  it("refuses to block a whole host from a suggestion", async () => {
    const res = await app.request(
      "/v2/org/learning/rules",
      post("/v2/org/learning/rules", {
        hostPattern: "api.example.com",
        pathPattern: "/*",
        action: "block",
      }),
    );
    expect(res.status).toBe(422);
    expect(calls.accepted).toHaveLength(0);
  });
});

describe("GET /v2/org/learning/export", () => {
  it("answers a document with the control and the vault slugs", async () => {
    const res = await app.request("/v2/org/learning/export", authed);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      schema: string;
      exportedAt: string;
      paths: {
        control: { action: string; vaultSlugs: string[] };
        firstSeenAt: string;
      }[];
      omitted: unknown[];
    };
    expect(body.schema).toBe("onecli.learning/v1");
    expect(body.exportedAt).toBe("2026-01-03T00:00:00.000Z");
    expect(body.paths[0]?.control).toEqual({
      action: "ask",
      rateLimit: null,
      vaultSlugs: ["prod"],
    });
    expect(body.paths[0]?.firstSeenAt).toBe("2026-01-01T00:00:00.000Z");
    expect(body.omitted).toEqual([]);
  });

  it("401s without credentials", async () => {
    const res = await app.request("/v2/org/learning/export");
    expect(res.status).toBe(401);
  });
});

describe("POST /v2/org/learning/import", () => {
  const document = () => JSON.parse(JSON.stringify(exported));

  it("previews by default: dryRun is true when the body does not say", async () => {
    const res = await app.request(
      "/v2/org/learning/import",
      post("/v2/org/learning/import", { document: document() }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()) as { dryRun: boolean }).toMatchObject({
      dryRun: true,
      created: 1,
    });
    expect(calls.imports[0]?.dryRun).toBe(true);
  });

  it("applies when dryRun is false, and passes the document whole", async () => {
    const res = await app.request(
      "/v2/org/learning/import",
      post("/v2/org/learning/import", { dryRun: false, document: document() }),
    );
    expect(res.status).toBe(200);
    expect(calls.imports[0]?.dryRun).toBe(false);
    const sent = calls.imports[0]?.document as {
      paths: { control: { action: string } }[];
    };
    expect(sent.paths[0]?.control.action).toBe("ask");
  });

  it("422s a body that is not a learning document", async () => {
    const res = await app.request(
      "/v2/org/learning/import",
      post("/v2/org/learning/import", {
        document: { paths: [{ host: "api.example.com" }] },
      }),
    );
    expect(res.status).toBe(422);
    expect(calls.imports).toHaveLength(0);
  });

  it("422s a control that names no vault", async () => {
    const body = document();
    body.paths[0].control.vaultSlugs = [];
    const res = await app.request(
      "/v2/org/learning/import",
      post("/v2/org/learning/import", { document: body }),
    );
    expect(res.status).toBe(422);
  });

  it("401s without credentials", async () => {
    const res = await app.request("/v2/org/learning/import", {
      headers: { "Content-Type": "application/json" },
      method: "POST",
      body: JSON.stringify({ document: document() }),
    });
    expect(res.status).toBe(401);
    expect(calls.imports).toHaveLength(0);
  });
});
