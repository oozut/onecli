import { z } from "@hono/zod-openapi";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { ApiEnv } from "../../types";
import { networkHostPatternShapeError } from "../../validations/secret";
import { ServiceError } from "../../services/errors";
import {
  LEARNING_DEFAULT_DAYS,
  LEARNING_DOCUMENT_SCHEMA,
  LEARNING_IMPORT_MAX,
  LEARNING_MAX_DAYS,
  acceptLearnedPath,
  exportLearnedPaths,
  importLearnedPaths,
  learnedPathsFor,
} from "../../services/learning/learning-service";
import { v2Route } from "./route";
import { errorJson } from "./errors";

/**
 * `/v2/org/learning`: what the request log says an agent really does, and
 * the one call that turns a learned path into a rule.
 *
 * Learning collects nothing: it reads the log the gateway already kept (the
 * same rows `/v2/activity` draws) and compares the paths with the rules
 * enforced now. A suggestion needs no rule to exist yet; accepting one
 * writes an ordinary organization rule, so the only thing that changes what
 * the gateway does is a rule, made the same way the Rules screen makes one.
 *
 * Admin-only, as rule writes are: a suggestion becomes an organization rule.
 */

const ORG_AUTH = { requireWorkspace: false } as const;

const shared = {
  auth: "user",
  authOptions: ORG_AUTH,
  role: "admin",
} as const;

/** What the rules did with the requests behind one learned path. */
const resultsSchema = z
  .object({
    allowed: z.number().int(),
    blocked: z.number().int(),
    approval: z.number().int(),
    rateLimited: z.number().int(),
    unknown: z.number().int(),
  })
  .openapi("LearningResults");

/** The enforced rule that already decides the paths, when one does. */
const governorSchema = z
  .object({
    ruleId: z.string(),
    ruleName: z.string(),
    scope: z.enum(["organization", "workspace"]),
    action: z.enum(["allow", "block"]),
    requireApproval: z.boolean(),
  })
  .openapi("LearningGovernor");

/** One pattern the agents' traffic forms. */
export const learnedPathSchema = z
  .object({
    key: z
      .string()
      .openapi({ description: "Stable for the same host and pattern." }),
    host: z.string(),
    pathPattern: z.string().openapi({
      description:
        "The path pattern, wildcarded where the requests carried ids and pinned to the depth they had.",
    }),
    methods: z.array(z.string()),
    requests: z.number().int(),
    distinctPaths: z.number().int().openapi({
      description: "Distinct request paths behind the pattern (sampled).",
    }),
    examplePath: z.string(),
    vaultIds: z.array(z.string()),
    serviceIds: z.array(z.string()).openapi({
      description: "The services whose value the requests carried. Ids only.",
    }),
    services: z.array(z.object({ id: z.string(), name: z.string() })).openapi({
      description:
        "The names of the path's services you can use now. A service you cannot use, or a deleted one, is left out.",
    }),
    firstSeenAt: z.string().openapi({ description: "ISO 8601." }),
    lastSeenAt: z.string().openapi({ description: "ISO 8601." }),
    results: resultsSchema,
    governedBy: governorSchema.nullable().openapi({
      description:
        "The enforced rule that already decides every sampled path. null: no rule does.",
    }),
  })
  .openapi("LearnedPath");

const learnQuerySchema = z.object({
  vault: z.string().min(1).max(64).optional().openapi({
    description: "Only requests on this vault.",
  }),
  days: z.coerce
    .number()
    .int()
    .min(1)
    .max(LEARNING_MAX_DAYS)
    .optional()
    .openapi({
      description: `Days of the log to read (default ${LEARNING_DEFAULT_DAYS}, at most ${LEARNING_MAX_DAYS}).`,
    }),
});

const learnedPathsAnswerSchema = z.object({ data: z.array(learnedPathSchema) });

export const listLearnedPathsRoute = v2Route({
  method: "get",
  path: "/org/learning/paths",
  ...shared,
  summary: "List learned paths",
  description:
    "The paths agents requested, clustered into patterns, and whether an enforced rule already decides each. Ungoverned paths come first.",
  request: { query: learnQuerySchema },
  responses: {
    200: {
      description: "The learned paths.",
      content: { "application/json": { schema: learnedPathsAnswerSchema } },
    },
    403: errorJson("You cannot use the vault in ?vault=."),
    404: errorJson("No such vault in this organization."),
  },
});

const acceptBodySchema = z
  .object({
    hostPattern: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .superRefine((value, ctx) => {
        const problem = networkHostPatternShapeError(value);
        if (problem !== null)
          ctx.addIssue({ code: "custom", message: problem });
      }),
    pathPattern: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .refine((value) => value.startsWith("/"), {
        message: "A path pattern starts with /.",
      }),
    action: z.enum(["allow", "ask", "block"]).openapi({
      description:
        "allow: the path goes through; ask: it waits for a person; block: it is refused.",
    }),
    vaultIds: z.array(z.string().min(1)).max(100).optional().openapi({
      description:
        "The vaults the rule is narrowed to. Empty: every vault of the organization.",
    }),
    name: z.string().trim().min(1).max(255).optional(),
  })
  .openapi("AcceptLearnedPath");

/** The write's answer: the rule the suggestion became. */
export const acceptedSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    action: z.enum(["allow", "block"]),
    requireApproval: z.boolean(),
  })
  .openapi("AcceptedLearnedPath");

export const acceptLearnedPathRoute = v2Route({
  method: "post",
  path: "/org/learning/rules",
  ...shared,
  summary: "Make a rule from a learned path",
  description:
    "Writes an organization rule for a learned path, narrowed to the vaults sent. It is enforced when the call returns.",
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: acceptBodySchema } },
    },
  },
  responses: {
    201: {
      description: "The rule the suggestion became.",
      content: { "application/json": { schema: acceptedSchema } },
    },
    403: errorJson(
      "You may not change this organization's rules, or an action the rule uses is not available to it.",
    ),
    422: errorJson("A vault of this rule is not yours."),
  },
});

/**
 * The control a document carries for one path: what the rule should do, and
 * — for an allow — how many requests it takes. It names vaults by slug, which
 * is the only vault name that is portable between deployments.
 */
export const learningControlSchema = z
  .object({
    action: z.enum(["allow", "ask", "deny"]).openapi({
      description:
        "allow: the path goes through; ask: it waits for a person; deny: it is refused.",
    }),
    rateLimit: z
      .object({
        count: z.number().int().min(1).max(1_000_000),
        window: z.enum(["minute", "hour", "day"]),
      })
      .nullable()
      .openapi({
        description:
          '"N per window" on an allow. A limit on a deny is kept but not applied while refused.',
      }),
    vaultSlugs: z.array(z.string().min(1).max(200)).min(1).max(100).openapi({
      description: "The vaults the rule is narrowed to. Never empty.",
    }),
  })
  .openapi("LearningControl");

/** One learned path as a document carries it: the API's fields, plus control. */
export const learningExportPathSchema = learnedPathSchema
  .omit({
    key: true,
    governedBy: true,
    vaultIds: true,
    serviceIds: true,
    services: true,
  })
  .extend({ control: learningControlSchema })
  .openapi("LearningExportPath");

/** A path the export could not name portably, and why. */
export const omittedLearnedPathSchema = z
  .object({
    host: z.string(),
    pathPattern: z.string(),
    reason: z.enum(["vault-without-slug"]),
  })
  .openapi("OmittedLearnedPath");

/** The file's whole shape. `schema` marks the format and its version. */
export const learningDocumentSchema = z
  .object({
    schema: z.literal(LEARNING_DOCUMENT_SCHEMA),
    exportedAt: z.string().openapi({ description: "ISO 8601." }),
    paths: z.array(learningExportPathSchema).max(1000),
    omitted: z.array(omittedLearnedPathSchema),
  })
  .openapi("LearningDocument");

const importBodySchema = z
  .object({
    dryRun: z.boolean().optional().openapi({
      description:
        "Preview the outcome and write nothing. This is the default.",
    }),
    document: learningDocumentSchema,
  })
  .openapi("ImportLearningDocument");

export const importOutcomeSchema = z
  .object({
    index: z.number().int(),
    host: z.string(),
    pathPattern: z.string(),
    action: z.enum(["allow", "ask", "deny"]),
    outcome: z.enum(["create", "exists", "invalid"]),
    reason: z.string().optional(),
    ruleId: z.string().optional(),
  })
  .openapi("LearningImportOutcome");

export const importAnswerSchema = z
  .object({
    dryRun: z.boolean(),
    entries: z.array(importOutcomeSchema),
    created: z.number().int(),
    skipped: z.number().int(),
    invalid: z.number().int(),
  })
  .openapi("LearningImportAnswer");

export const exportLearnedPathsRoute = v2Route({
  method: "get",
  path: "/org/learning/export",
  ...shared,
  summary: "Export learned paths",
  description:
    "The learned paths of the span as a portable document: the API's fields, plus the control each path proposes and the vaults it was seen on, by slug. A path seen on a vault without a slug is listed under `omitted`.",
  request: { query: learnQuerySchema },
  responses: {
    200: {
      description: "The learning document.",
      content: { "application/json": { schema: learningDocumentSchema } },
    },
    403: errorJson("You cannot use the vault in ?vault=."),
    404: errorJson("No such vault in this organization."),
  },
});

export const importLearnedPathsRoute = v2Route({
  method: "post",
  path: "/org/learning/import",
  ...shared,
  summary: "Import learned paths as rules",
  description: `Applies a learning document as organization rules, narrowed to the vaults it names. Writes nothing unless dryRun is false. A rule that already exists is skipped; a path whose vault slug is unknown, or whose control is impossible, is refused with its reason. At most ${LEARNING_IMPORT_MAX} paths.`,
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: importBodySchema } },
    },
  },
  responses: {
    200: {
      description: "What each path did, or would do.",
      content: { "application/json": { schema: importAnswerSchema } },
    },
    403: errorJson(
      "You may not change this organization's rules, or an action the rule uses is not available to it.",
    ),
    422: errorJson(
      "The file is not a learning document, carries no paths, or carries more than the limit.",
    ),
  },
});

export const registerLearningRoutes = (app: OpenAPIHono<ApiEnv>) => {
  app.openapi(listLearnedPathsRoute, async (c) => {
    const auth = c.get("auth");
    const query = c.req.valid("query");
    const learned = await learnedPathsFor(auth, {
      vaultId: query.vault,
      days: query.days,
    });
    return c.json(
      {
        data: learned.map((path) => ({
          ...path,
          firstSeenAt: path.firstSeenAt.toISOString(),
          lastSeenAt: path.lastSeenAt.toISOString(),
        })),
      },
      200,
    );
  });

  app.openapi(acceptLearnedPathRoute, async (c) => {
    const auth = c.get("auth");
    const body = c.req.valid("json");
    if (body.action === "block" && body.pathPattern === "/*") {
      throw new ServiceError(
        "UNPROCESSABLE",
        "Blocking every path of a host needs the Rules screen.",
      );
    }
    const rule = await acceptLearnedPath(auth, body);
    return c.json(
      {
        id: rule.id,
        name: rule.name,
        action:
          rule.action === "block" ? ("block" as const) : ("allow" as const),
        requireApproval: rule.requireApproval,
      },
      201,
    );
  });

  app.openapi(exportLearnedPathsRoute, async (c) => {
    const auth = c.get("auth");
    const query = c.req.valid("query");
    const document = await exportLearnedPaths(auth, {
      vaultId: query.vault,
      days: query.days,
    });
    return c.json(
      {
        ...document,
        exportedAt: document.exportedAt.toISOString(),
        paths: document.paths.map((path) => ({
          ...path,
          firstSeenAt: path.firstSeenAt.toISOString(),
          lastSeenAt: path.lastSeenAt.toISOString(),
        })),
      },
      200,
    );
  });

  app.openapi(importLearnedPathsRoute, async (c) => {
    const auth = c.get("auth");
    const body = c.req.valid("json");
    const answer = await importLearnedPaths(auth, body.document, {
      dryRun: body.dryRun ?? true,
    });
    return c.json(answer, 200);
  });
};
