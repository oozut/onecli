import type { z } from "zod";
import type {
  learningDocumentSchema,
  learnedPathSchema,
} from "@onecli/api/lib/openapi/learning";
import type { QueryKeys } from "./keys";
import { v2Get, v2Post } from "./v2-client";

/**
 * `/v2/org/learning`: the paths agents really used, clustered into patterns,
 * on the log the gateway already kept. Accepting one writes an ordinary
 * organization rule — the same rule the Rules screen writes.
 *
 * The type import keeps the server's zod schemas out of the browser bundle.
 */
export type LearnedPath = z.infer<typeof learnedPathSchema>;
export type LearnedPathAction = "allow" | "ask" | "block";

export interface LearnedPathFilters {
  /** One vault's requests; null = every vault the caller can read. */
  vault?: string | null;
  /** Days of the log to read. The API's default applies when null. */
  days?: number | null;
}

export interface AcceptLearnedPathBody {
  hostPattern: string;
  pathPattern: string;
  action: LearnedPathAction;
  /** Narrow the rule to these vaults. Empty: every vault of the org. */
  vaultIds?: string[];
}

/** The file a learning export writes and an import reads. */
export type LearningDocument = z.infer<typeof learningDocumentSchema>;
export type LearningDocumentPath = LearningDocument["paths"][number];
export type LearningControl = LearningDocumentPath["control"];

/** What each path of an import did, or would do. */
export interface LearningImportOutcome {
  index: number;
  host: string;
  pathPattern: string;
  action: LearningControl["action"];
  outcome: "create" | "exists" | "invalid";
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

/** The rule a suggestion became. */
export interface AcceptedLearnedPath {
  id: string;
  name: string;
  action: "allow" | "block";
  requireApproval: boolean;
}

/** This screen's keys, under the organization's `/v2` root. */
export const learningKeys = (queryKeys: QueryKeys) => {
  const root = () => [...queryKeys.v2.root(), "learning"] as const;
  return {
    root,
    list: (filters: LearnedPathFilters) =>
      [...root(), "list", filters.vault ?? "-", filters.days ?? "-"] as const,
  };
};

export const list = ({ vault, days }: LearnedPathFilters = {}): Promise<{
  data: LearnedPath[];
}> => {
  const query = new URLSearchParams();
  if (vault) query.set("vault", vault);
  if (days) query.set("days", String(days));
  const search = query.toString();
  return v2Get<{ data: LearnedPath[] }>(
    `/org/learning/paths${search ? `?${search}` : ""}`,
  );
};

/** The span as a document, for a file. */
export const exportDocument = ({
  vault,
  days,
}: LearnedPathFilters = {}): Promise<LearningDocument> => {
  const query = new URLSearchParams();
  if (vault) query.set("vault", vault);
  if (days) query.set("days", String(days));
  const search = query.toString();
  return v2Get<LearningDocument>(
    `/org/learning/export${search ? `?${search}` : ""}`,
  );
};

/**
 * Applies a document. `dryRun` is the default on the server too, so a caller
 * that forgets it previews rather than writes.
 */
export const importDocument = (
  document: LearningDocument,
  dryRun: boolean,
): Promise<LearningImportAnswer> =>
  v2Post<LearningImportAnswer>("/org/learning/import", { document, dryRun });

/** One key per click, so a retried accept makes one rule. */
export const accept = (
  body: AcceptLearnedPathBody,
  idempotencyKey: string,
): Promise<AcceptedLearnedPath> =>
  v2Post<AcceptedLearnedPath>("/org/learning/rules", body, { idempotencyKey });
