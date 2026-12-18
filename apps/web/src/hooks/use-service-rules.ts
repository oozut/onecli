"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  exportBook,
  importBook,
  list,
  serviceRuleKeys,
  type ServiceRuleBook,
  type ServiceRuleBookDocument,
  type ServiceRuleImportAnswer,
  type ServiceRulesView,
} from "@/lib/api/v2-service-rules";
import {
  orgRuleKeys,
  remove as removeOrgRule,
  update as updateOrgRule,
  type OrgRuleUpdate,
} from "@/lib/api/v2-org-rules";
import { retryUnlessRefused } from "@/lib/screens/refusals";
import { useQueryKeys } from "@/hooks/use-query-keys";

/** The rules that decide requests for one service. */
export const useServiceRules = (serviceId: string) => {
  const keys = serviceRuleKeys(useQueryKeys());
  return useQuery<ServiceRulesView>({
    queryKey: keys.forService(serviceId),
    queryFn: () => list(serviceId),
    retry: retryUnlessRefused,
  });
};

/**
 * A rule written here is an organization rule: the service's list and the
 * Rules screen both read it, so both are asked for again.
 */
const useInvalidateRules = () => {
  const queryKeys = useQueryKeys();
  const keys = serviceRuleKeys(queryKeys);
  const ruleKeys = orgRuleKeys(queryKeys);
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      // A rule is organization-wide and matches every service on its host:
      // every service's cached rule list is refreshed, not only this one's.
      queryClient.invalidateQueries({ queryKey: keys.root() }),
      queryClient.invalidateQueries({ queryKey: ruleKeys.root() }),
    ]);
  };
};

/** Changes a rule's level (or switches it off): `PATCH /v2/org/rules/{id}`. */
export const useChangeServiceRule = () => {
  const invalidate = useInvalidateRules();
  return useMutation<
    unknown,
    Error,
    { id: string; name: string; body: OrgRuleUpdate; done: string }
  >({
    mutationFn: ({ id, body }) => updateOrgRule(id, body),
    onSuccess: async (_rule, { done }) => {
      toast.success(done);
      await invalidate();
    },
  });
};

/** Deletes a rule: `DELETE /v2/org/rules/{id}`. */
export const useDeleteServiceRule = () => {
  const invalidate = useInvalidateRules();
  return useMutation<void, Error, { id: string; name: string }>({
    mutationFn: ({ id }) => removeOrgRule(id),
    onSuccess: async (_result, { name }) => {
      toast.success(`Deleted ${name}`);
      await invalidate();
    },
  });
};

/** The service's rule book as a document (`GET .../rules/export`). */
export const useExportServiceRules = (serviceId: string) =>
  useMutation<ServiceRuleBook, Error, void>({
    mutationFn: () => exportBook(serviceId),
  });

/**
 * Applies a service's rule book. A dry run writes nothing, so it invalidates
 * nothing; an apply writes rules the service section and the Rules screen
 * must both read again.
 */
export const useImportServiceRules = (serviceId: string) => {
  const invalidate = useInvalidateRules();
  return useMutation<
    ServiceRuleImportAnswer,
    Error,
    { document: ServiceRuleBookDocument; dryRun: boolean }
  >({
    mutationFn: ({ document, dryRun }) =>
      importBook(serviceId, document, dryRun),
    onSuccess: async (answer) => {
      if (answer.dryRun) return;
      toast.success(
        `Rule book applied: ${answer.created} created, ${answer.skipped} already there`,
      );
      await invalidate();
    },
  });
};
