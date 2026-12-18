import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hono } from "hono";
import type { ApiEnv } from "../../types";

// Route-level tests for `/v2/services/{id}/rules`: who may read and who may
// apply a rule book, the default dry run, the wire shape (instants as ISO
// strings), and the document validation. The service module is mocked.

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
  imports: [] as {
    serviceId: string;
    document: unknown;
    dryRun: boolean;
  }[],
}));

const listed = {
  service: {
    id: "svc-1",
    name: "GitHub key",
    kind: "api_key" as const,
    vaultId: "v1",
    hosts: ["api.github.com"],
  },
  rules: [
    {
      id: "rule-1",
      name: "Ask issues",
      description: null,
      source: "custom",
      enabled: true,
      action: "allow" as const,
      requireApproval: true,
      rateLimit: null,
      rateLimitWindow: null,
      conditions: null,
      identities: [],
      targets: [
        {
          kind: "network" as const,
          label: "api.github.com/repos/*/issues",
          hostPattern: "api.github.com",
          pathPattern: "/repos/*/issues",
          method: null,
        },
      ],
    },
  ],
};

const exported = {
  openapi: "3.1.0" as const,
  info: {
    title: "OneCLI rule book: GitHub key",
    version: "1.0.0",
    description: "Endpoint rules.",
  },
  paths: {
    "/repos/*/issues": {
      "x-onecli-rules": [
        {
          name: "Ask issues",
          enabled: true,
          hostPattern: "api.github.com",
          pathPattern: "/repos/*/issues",
          method: null,
          control: { action: "ask" as const, rateLimit: null },
        },
      ],
    },
  },
  "x-onecli-rule-book": {
    schema: "onecli.service-rules/v2" as const,
    exportedAt: "2026-01-03T00:00:00.000Z",
    service: {
      name: "GitHub key",
      kind: "api_key" as const,
      hosts: ["api.github.com"],
    },
    rules: [
      {
        name: "Ask issues",
        enabled: true,
        control: { action: "ask" as const, rateLimit: null },
        targets: [
          {
            hostPattern: "api.github.com",
            pathPattern: "/repos/*/issues",
            method: null,
          },
        ],
      },
    ],
  },
};

vi.mock("../../services/service-rules-service", () => ({
  LEGACY_SERVICE_RULE_BOOK_SCHEMA: "onecli.service-rules/v1",
  SERVICE_RULE_BOOK_OPENAPI_VERSION: "3.1.0",
  SERVICE_RULE_BOOK_SCHEMA: "onecli.service-rules/v2",
  SERVICE_RULE_IMPORT_MAX: 200,
  SERVICE_RULE_TARGETS_MAX: 100,
  listServiceRules: async () => listed,
  exportServiceRules: async () => exported,
  importServiceRules: async (
    _auth: unknown,
    serviceId: string,
    document: unknown,
    { dryRun }: { dryRun: boolean },
  ) => {
    calls.imports.push({ serviceId, document, dryRun });
    return {
      dryRun,
      entries: [{ index: 0, name: "Ask issues", outcome: "create" }],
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

const post = (body: unknown) => ({
  headers: {
    ...authed.headers,
    "Content-Type": "application/json",
  },
  method: "POST",
  body: JSON.stringify(body),
});

const book = {
  openapi: "3.1.0",
  info: {
    title: "OneCLI rule book: GitHub key",
    version: "1.0.0",
    description: "Endpoint rules.",
  },
  paths: {
    "/repos/*/issues": {
      "x-onecli-rules": [
        {
          name: "Ask issues",
          enabled: true,
          hostPattern: "api.github.com",
          pathPattern: "/repos/*/issues",
          method: null,
          control: { action: "ask", rateLimit: null },
        },
      ],
    },
  },
  "x-onecli-rule-book": {
    schema: "onecli.service-rules/v2",
    exportedAt: "2026-01-03T00:00:00.000Z",
    service: {
      name: "GitHub key",
      kind: "api_key",
      hosts: ["api.github.com"],
    },
    rules: [
      {
        name: "Ask issues",
        enabled: true,
        control: { action: "ask", rateLimit: null },
        targets: [
          {
            hostPattern: "api.github.com",
            pathPattern: "/repos/*/issues",
            method: null,
          },
        ],
      },
    ],
  },
};

const legacyBook = {
  schema: "onecli.service-rules/v1",
  exportedAt: "2026-01-03T00:00:00.000Z",
  service: { name: "GitHub key", kind: "api_key", hosts: ["api.github.com"] },
  rules: [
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
  ],
};

beforeEach(() => {
  store.members = [
    { organizationId: "org-1", userId: "user-1", role: "admin" },
  ];
  calls.imports = [];
});

describe("GET /v2/services/{id}/rules", () => {
  it("answers the rules that decide the service", async () => {
    const res = await app.request("/v2/services/svc-1/rules", authed);
    expect(res.status).toBe(200);
    const body = (await res.json()) as typeof listed;
    expect(body.service.hosts).toEqual(["api.github.com"]);
    expect(body.rules[0]?.targets[0]?.kind).toBe("network");
  });

  it("401s without credentials", async () => {
    expect((await app.request("/v2/services/svc-1/rules")).status).toBe(401);
  });
});

describe("GET /v2/services/{id}/rules/export", () => {
  it("answers an OpenAPI 3.1 rule book with the rule settings extension", async () => {
    const res = await app.request("/v2/services/svc-1/rules/export", authed);
    expect(res.status).toBe(200);
    const body = (await res.json()) as typeof exported;
    expect(body.openapi).toBe("3.1.0");
    expect(body.info.title).toContain("GitHub key");
    expect(Object.keys(body.paths)).toEqual(["/repos/*/issues"]);
    expect(body["x-onecli-rule-book"].exportedAt).toBe(
      "2026-01-03T00:00:00.000Z",
    );
    expect(body["x-onecli-rule-book"].rules).toHaveLength(1);
  });
});

describe("POST /v2/services/{id}/rules/import", () => {
  it("previews by default and writes only when dryRun is false", async () => {
    const preview = await app.request(
      "/v2/services/svc-1/rules/import",
      post({ document: book }),
    );
    expect(preview.status).toBe(200);
    expect(calls.imports.at(-1)).toMatchObject({
      serviceId: "svc-1",
      dryRun: true,
    });
    const applied = await app.request(
      "/v2/services/svc-1/rules/import",
      post({ dryRun: false, document: book }),
    );
    expect(applied.status).toBe(200);
    expect(calls.imports.at(-1)).toMatchObject({ dryRun: false });
  });

  it("accepts a legacy flat v1 rule book too", async () => {
    const res = await app.request(
      "/v2/services/svc-1/rules/import",
      post({ document: legacyBook }),
    );
    expect(res.status).toBe(200);
    expect(calls.imports.at(-1)).toMatchObject({
      serviceId: "svc-1",
      document: legacyBook,
      dryRun: true,
    });
  });

  it("401s a member: a rule write is an admin's", async () => {
    store.members = [
      { organizationId: "org-1", userId: "user-1", role: "member" },
    ];
    const res = await app.request(
      "/v2/services/svc-1/rules/import",
      post({ document: book }),
    );
    expect(res.status).toBe(401);
    expect(calls.imports).toHaveLength(0);
  });

  it("422s a document of another schema or with too many rules", async () => {
    const wrong = await app.request(
      "/v2/services/svc-1/rules/import",
      post({
        document: { schema: "onecli.learning/v1", rules: legacyBook.rules },
      }),
    );
    expect(wrong.status).toBe(422);
    const many = await app.request(
      "/v2/services/svc-1/rules/import",
      post({
        document: {
          ...book,
          "x-onecli-rule-book": {
            ...book["x-onecli-rule-book"],
            rules: Array.from(
              { length: 201 },
              () => book["x-onecli-rule-book"].rules[0],
            ),
          },
        },
      }),
    );
    expect(many.status).toBe(422);
    expect(calls.imports).toHaveLength(0);
  });
});
