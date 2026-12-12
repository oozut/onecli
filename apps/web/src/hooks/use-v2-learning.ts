"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  accept,
  learningKeys,
  list,
  type AcceptLearnedPathBody,
  type AcceptedLearnedPath,
  type LearnedPath,
  type LearnedPathAction,
  type LearnedPathFilters,
} from "@/lib/api/v2-learning";
import { orgRuleKeys } from "@/lib/api/v2-org-rules";
import { retryUnlessRefused } from "@/lib/screens/refusals";
import { useQueryKeys } from "@/hooks/use-query-keys";

/** The paths learned from the request log, ungoverned first. */
export const useLearnedPaths = (filters: LearnedPathFilters = {}) => {
  const keys = learningKeys(useQueryKeys());
  return useQuery<{ data: LearnedPath[] }>({
    queryKey: keys.list(filters),
    queryFn: () => list(filters),
    retry: retryUnlessRefused,
  });
};

const ACCEPTED_LABEL: Record<LearnedPathAction, string> = {
  allow: "Rule created: the path is allowed",
  ask: "Rule created: the path asks first",
  block: "Rule created: the path is refused",
};

/**
 * The accept writes a rule the API enforces at once, so both this list (the
 * path is now governed) and the Rules table below are asked for again.
 */
export const useAcceptLearnedPath = () => {
  const queryKeys = useQueryKeys();
  const keys = learningKeys(queryKeys);
  const ruleKeys = orgRuleKeys(queryKeys);
  const queryClient = useQueryClient();
  return useMutation<
    AcceptedLearnedPath,
    Error,
    { body: AcceptLearnedPathBody; idempotencyKey: string }
  >({
    mutationFn: ({ body, idempotencyKey }) => accept(body, idempotencyKey),
    onSuccess: async (_rule, { body }) => {
      toast.success(ACCEPTED_LABEL[body.action]);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.root() }),
        queryClient.invalidateQueries({ queryKey: ruleKeys.root() }),
      ]);
    },
  });
};
