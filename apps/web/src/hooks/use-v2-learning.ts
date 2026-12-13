"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  accept,
  exportDocument,
  importDocument,
  learningKeys,
  list,
  type AcceptLearnedPathBody,
  type AcceptedLearnedPath,
  type LearnedPath,
  type LearnedPathAction,
  type LearnedPathFilters,
  type LearningDocument,
  type LearningImportAnswer,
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

/** The span as a portable document (`GET /v2/org/learning/export`). */
export const useExportLearning = () =>
  useMutation<LearningDocument, Error, LearnedPathFilters>({
    mutationFn: (filters) => exportDocument(filters),
  });

/**
 * Apply a document. A dry run writes nothing, so it invalidates nothing; an
 * apply writes rules the panel and the table must both read again.
 */
export const useImportLearning = () => {
  const queryKeys = useQueryKeys();
  const keys = learningKeys(queryKeys);
  const ruleKeys = orgRuleKeys(queryKeys);
  const queryClient = useQueryClient();
  return useMutation<
    LearningImportAnswer,
    Error,
    { document: LearningDocument; dryRun: boolean }
  >({
    mutationFn: ({ document, dryRun }) => importDocument(document, dryRun),
    onSuccess: async (answer) => {
      if (answer.dryRun) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.root() }),
        queryClient.invalidateQueries({ queryKey: ruleKeys.root() }),
      ]);
    },
  });
};
