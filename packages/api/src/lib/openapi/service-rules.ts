import { z } from "@hono/zod-openapi";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { ApiEnv } from "../../types";
import { SERVICE_KINDS } from "../../services/service-service";
import {
  LEGACY_SERVICE_RULE_BOOK_SCHEMA,
  SERVICE_RULE_BOOK_OPENAPI_VERSION,
  SERVICE_RULE_BOOK_SCHEMA,
  SERVICE_RULE_IMPORT_MAX,
  SERVICE_RULE_TARGETS_MAX,
  exportServiceRules,
  importServiceRules,
  listServiceRules,
} from "../../services/service-rules-service";
import { v2Route } from "./route";
import { errorJson, idParams } from "./errors";
import { VAULT_AUTH } from "./vaults";

/**
 * `/v2/services/{id}/rules`: the policy rules that decide requests for one
 * service (its hosts/paths, or a rule targeting the service itself), with
 * the level each was given. Also its rule book: the service's path rules as
 * a portable document — export writes it, import applies it back as
 * organization rules narrowed to the service's vault.
 *
 * A read answers to anyone who can use the service's vault; a rule write is
 * an organization rule write, so the import is admin-only, like every rule
 * write.
 */

const shared = { auth: "user", authOptions: VAULT_AUTH } as const;

const windowSchema = z.enum(["minute", "hour", "day"]);

export const serviceRuleTargetSchema = z
  .object({
    kind: z.enum(["network", "secret", "app"]),
    label: z.string().openapi({
      description: "The target in words, for the screen.",
    }),
    hostPattern: z.string().nullable(),
    pathPattern: z.string().nullable(),
    method: z.string().nullable(),
  })
  .openapi("ServiceRuleTarget");

export const serviceRuleConditionSchema = z
  .object({
    target: z.literal("body"),
    operator: z.literal("contains"),
    text: z.string().min(1).max(1000),
    key: z.string().max(500).optional(),
  })
  .openapi("ServiceRuleCondition");

const accessLimitConditionsSchema = z.union([
  z.object({
    repositories: z.array(z.string().min(1).max(400)).min(1).max(1000),
  }),
  z.object({
    folders: z.array(z.string().min(1).max(1024)).min(1).max(100),
  }),
  z.object({
    driveFolders: z.array(z.string().min(1).max(8192)).min(1).max(100),
  }),
]);

export const serviceRuleConditionsSchema = z
  .union([
    z.array(serviceRuleConditionSchema).max(10),
    accessLimitConditionsSchema,
  ])
  .nullable()
  .openapi("ServiceRuleConditions");

export const serviceRuleIdentitySchema = z
  .object({
    type: z.enum(["user", "group"]),
    id: z.string(),
  })
  .openapi("ServiceRuleIdentity");

export const serviceRuleSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    source: z.string(),
    enabled: z.boolean(),
    action: z.enum(["allow", "block"]),
    requireApproval: z.boolean(),
    rateLimit: z.number().int().nullable(),
    rateLimitWindow: windowSchema.nullable(),
    conditions: serviceRuleConditionsSchema,
    identities: z.array(serviceRuleIdentitySchema),
    targets: z.array(serviceRuleTargetSchema).openapi({
      description: "Only the rule's targets that match this service.",
    }),
  })
  .openapi("ServiceRule");

export const serviceRulesSchema = z
  .object({
    service: z.object({
      id: z.string(),
      name: z.string(),
      kind: z.enum(SERVICE_KINDS),
      vaultId: z.string(),
      hosts: z.array(z.string()),
    }),
    rules: z.array(serviceRuleSchema),
  })
  .openapi("ServiceRules");

/** One level of a rule book: allow, ask first or refuse, with a limit. */
export const serviceRuleBookControlSchema = z
  .object({
    action: z.enum(["allow", "ask", "deny"]),
    rateLimit: z
      .object({
        count: z.number().int().min(1).max(1_000_000),
        window: windowSchema,
      })
      .nullable(),
  })
  .openapi("ServiceRuleBookControl");

export const serviceRuleBookTargetSchema = z
  .object({
    hostPattern: z.string().min(1).max(1000),
    pathPattern: z.string().max(1000).nullable(),
    method: z.string().max(10).nullable(),
  })
  .openapi("ServiceRuleBookTarget");

export const serviceRuleBookRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(255).nullable(),
    enabled: z.boolean(),
    control: serviceRuleBookControlSchema,
    conditions: serviceRuleConditionsSchema.optional(),
    identities: z.array(serviceRuleIdentitySchema).optional(),
    targets: z.array(serviceRuleBookTargetSchema).max(SERVICE_RULE_TARGETS_MAX),
  })
  .openapi("ServiceRuleBookRule");

const legacyServiceRuleBookRuleSchema = z.object({
  name: z.string().trim().min(1).max(255).nullable().optional(),
  control: serviceRuleBookControlSchema,
  conditions: serviceRuleConditionsSchema.optional(),
  identities: z.array(serviceRuleIdentitySchema).optional(),
  targets: z.array(serviceRuleBookTargetSchema).max(SERVICE_RULE_TARGETS_MAX),
});

export const serviceRuleBookPathRuleSchema = z
  .object({
    name: z.string(),
    enabled: z.boolean(),
    hostPattern: z.string(),
    pathPattern: z.string().nullable(),
    method: z.string().nullable(),
    control: serviceRuleBookControlSchema,
    conditions: serviceRuleConditionsSchema.optional(),
    identities: z.array(serviceRuleIdentitySchema).optional(),
  })
  .openapi("ServiceRuleBookPathRule");

const serviceRuleBookExtensionSchema = z
  .object({
    schema: z.literal(SERVICE_RULE_BOOK_SCHEMA),
    exportedAt: z.string().openapi({ description: "ISO 8601." }),
    service: z.object({
      name: z.string(),
      kind: z.enum(SERVICE_KINDS),
      hosts: z.array(z.string()),
    }),
    rules: z.array(serviceRuleBookRuleSchema).max(SERVICE_RULE_IMPORT_MAX),
  })
  .openapi("ServiceRuleBookExtension");

/**
 * The exported rule book: an OpenAPI 3.1 document whose `paths` describe the
 * endpoints, with the rule settings under the `x-onecli-rule-book` extension
 * (the superseding standard for what OpenAPI cannot express).
 */
export const serviceRuleBookSchema = z
  .object({
    openapi: z.literal(SERVICE_RULE_BOOK_OPENAPI_VERSION),
    info: z.object({
      title: z.string(),
      version: z.string(),
      description: z.string(),
    }),
    paths: z.record(
      z.string(),
      z.object({
        "x-onecli-rules": z.array(serviceRuleBookPathRuleSchema),
      }),
    ),
    "x-onecli-rule-book": serviceRuleBookExtensionSchema,
  })
  .openapi("ServiceRuleBook");

/** The older flat rule book, still accepted on import. */
export const legacyServiceRuleBookSchema = z
  .object({
    schema: z.literal(LEGACY_SERVICE_RULE_BOOK_SCHEMA),
    exportedAt: z.string().openapi({ description: "ISO 8601." }),
    service: z.object({
      name: z.string(),
      kind: z.enum(SERVICE_KINDS),
      hosts: z.array(z.string()),
    }),
    rules: z
      .array(legacyServiceRuleBookRuleSchema)
      .max(SERVICE_RULE_IMPORT_MAX),
  })
  .openapi("LegacyServiceRuleBook");

export const serviceRuleBookDocumentSchema = z
  .union([serviceRuleBookSchema, legacyServiceRuleBookSchema])
  .openapi("ServiceRuleBookDocument");

const importBodySchema = z
  .object({
    dryRun: z.boolean().optional().openapi({
      description:
        "Preview the outcome and write nothing. This is the default.",
    }),
    document: serviceRuleBookDocumentSchema,
  })
  .openapi("ImportServiceRuleBook");

const importOutcomeSchema = z
  .object({
    index: z.number().int(),
    name: z.string(),
    outcome: z.enum(["create", "exists", "invalid"]),
    reason: z.string().optional(),
    ruleId: z.string().optional(),
  })
  .openapi("ServiceRuleImportOutcome");

export const serviceRuleImportAnswerSchema = z
  .object({
    dryRun: z.boolean(),
    entries: z.array(importOutcomeSchema),
    created: z.number().int(),
    skipped: z.number().int(),
    invalid: z.number().int(),
  })
  .openapi("ServiceRuleImportAnswer");

export const listServiceRulesRoute = v2Route({
  method: "get",
  path: "/services/{id}/rules",
  ...shared,
  summary: "List a service's rules",
  description:
    "The organization rules that decide requests for this service: a network target whose host (and path) can meet the service's hosts, an app target for the service's provider, or a secret target for every key at the vault level — and a rule narrowed to other vaults left out. In rule order, switched-off rules included.",
  request: { params: idParams("The service's id.") },
  responses: {
    200: {
      description: "The rules that decide this service's requests.",
      content: { "application/json": { schema: serviceRulesSchema } },
    },
    403: errorJson("You cannot use this service's vault."),
    404: errorJson("No such service in this organization."),
  },
});

export const exportServiceRulesRoute = v2Route({
  method: "get",
  path: "/services/{id}/rules/export",
  ...shared,
  summary: "Export a service's rule book",
  description:
    "The service's path rules (network targets) as an OpenAPI 3.1 document: `paths` lists the endpoints and `x-onecli-rule-book` carries the authoritative rule settings (level, limit, enabled, targets). Rules that match the service only at its vault-key level or by its app provider are listed by the service but not carried in the document.",
  request: { params: idParams("The service's id.") },
  responses: {
    200: {
      description: "The service's rule book.",
      content: { "application/json": { schema: serviceRuleBookSchema } },
    },
    403: errorJson("You cannot use this service's vault."),
    404: errorJson("No such service in this organization."),
  },
});

export const importServiceRulesRoute = v2Route({
  method: "post",
  path: "/services/{id}/rules/import",
  ...shared,
  role: "admin",
  summary: "Apply a service's rule book",
  description: `Applies a service's rule book (an OpenAPI 3.1 document with x-onecli-rule-book, or a legacy onecli.service-rules/v1 document) as organization rules, narrowed to the service's vault. Writes nothing unless dryRun is false. A rule that already exists is skipped; a rule whose target does not meet the service's hosts, or whose control is impossible, is refused with its reason. At most ${SERVICE_RULE_IMPORT_MAX} rules.`,
  request: {
    params: idParams("The service's id."),
    body: {
      required: true,
      content: { "application/json": { schema: importBodySchema } },
    },
  },
  responses: {
    200: {
      description: "What each rule did, or would do.",
      content: {
        "application/json": { schema: serviceRuleImportAnswerSchema },
      },
    },
    403: errorJson(
      "You may not change this organization's rules, or an action the rule uses is not available to it.",
    ),
    422: errorJson(
      "The file is not a service rule book, carries no rules, or carries more than the limit.",
    ),
  },
});

export const registerServiceRuleRoutes = (app: OpenAPIHono<ApiEnv>) => {
  app.openapi(listServiceRulesRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await listServiceRules(c.get("auth"), id), 200);
  });

  app.openapi(exportServiceRulesRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await exportServiceRules(c.get("auth"), id), 200);
  });

  app.openapi(importServiceRulesRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const answer = await importServiceRules(c.get("auth"), id, body.document, {
      dryRun: body.dryRun ?? true,
    });
    return c.json(answer, 200);
  });
};
