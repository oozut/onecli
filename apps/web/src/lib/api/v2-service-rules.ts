import type { z } from "zod";
import type {
  legacyServiceRuleBookSchema,
  serviceRuleBookSchema,
  serviceRuleImportAnswerSchema,
  serviceRulesSchema,
} from "@onecli/api/lib/openapi/service-rules";
import type { QueryKeys } from "./keys";
import { v2Get, v2Post } from "./v2-client";

/**
 * `/v2/services/{id}/rules`: the policy rules that decide requests for one
 * service, with the level each was given, and the service's rule book — its
 * path rules as a portable document for export and import.
 *
 * The type import keeps the server's zod schemas out of the browser bundle.
 */
export type ServiceRulesView = z.infer<typeof serviceRulesSchema>;
export type ServiceRule = ServiceRulesView["rules"][number];
export type ServiceRuleTarget = ServiceRule["targets"][number];

export type ServiceRuleBook = z.infer<typeof serviceRuleBookSchema>;
export type ServiceRuleBookRule =
  ServiceRuleBook["x-onecli-rule-book"]["rules"][number];
/** What an import reads: the OpenAPI 3.1 rule book or the legacy flat one. */
export type ServiceRuleBookDocument =
  | ServiceRuleBook
  | z.infer<typeof legacyServiceRuleBookSchema>;

export type ServiceRuleImportAnswer = z.infer<
  typeof serviceRuleImportAnswerSchema
>;
export type ServiceRuleImportOutcome =
  ServiceRuleImportAnswer["entries"][number];

/** This screen's keys, under the organization's `/v2` root. */
export const serviceRuleKeys = (queryKeys: QueryKeys) => {
  const root = () => [...queryKeys.v2.root(), "service-rules"] as const;
  return {
    root,
    forService: (serviceId: string) => [...root(), serviceId] as const,
  };
};

const base = (serviceId: string) =>
  `/services/${encodeURIComponent(serviceId)}/rules`;

/** The rules that decide requests for this service. */
export const list = (serviceId: string): Promise<ServiceRulesView> =>
  v2Get<ServiceRulesView>(base(serviceId));

/** The service's path rules as a portable document. */
export const exportBook = (serviceId: string): Promise<ServiceRuleBook> =>
  v2Get<ServiceRuleBook>(`${base(serviceId)}/export`);

/**
 * Applies a rule book. `dryRun` is the default on the server too, so a caller
 * that forgets it previews rather than writes.
 */
export const importBook = (
  serviceId: string,
  document: ServiceRuleBookDocument,
  dryRun: boolean,
): Promise<ServiceRuleImportAnswer> =>
  v2Post<ServiceRuleImportAnswer>(`${base(serviceId)}/import`, {
    document,
    dryRun,
  });
