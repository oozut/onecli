import { z } from "@hono/zod-openapi";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { ApiEnv } from "../../types";
import { networkHostPatternShapeError } from "../../validations/secret";
import { ServiceError } from "../../services/errors";
import {
  LEARNING_DEFAULT_DAYS,
  LEARNING_MAX_DAYS,
  acceptLearnedPath,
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
    firstSeenAt: z.string().openapi({ description: "ISO 8601." }),
    lastSeenAt: z.string().openapi({ description: "ISO 8601." }),
    results: resultsSchema,
    suggestion: z.enum(["allow", "ask"]).openapi({
      description:
        "The default action this path proposes: ask for writes and paths that waited, allow for reads that flowed.",
    }),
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
const acceptedSchema = z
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
};
