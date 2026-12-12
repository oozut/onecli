import type { z } from "zod";
import type { learnedPathSchema } from "@onecli/api/lib/openapi/learning";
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

/** One key per click, so a retried accept makes one rule. */
export const accept = (
  body: AcceptLearnedPathBody,
  idempotencyKey: string,
): Promise<AcceptedLearnedPath> =>
  v2Post<AcceptedLearnedPath>("/org/learning/rules", body, { idempotencyKey });
