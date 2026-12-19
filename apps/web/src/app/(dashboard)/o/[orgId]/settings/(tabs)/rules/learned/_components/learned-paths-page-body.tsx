"use client";

import { LearnedPathsPage } from "@/lib/screens/org-rules/learned-paths-page";

export interface LearnedPathsPageBodyProps {
  orgId: string;
}

/** All learned paths under their place in Settings. */
export const LearnedPathsPageBody = ({ orgId }: LearnedPathsPageBodyProps) => (
  <LearnedPathsPage orgId={orgId} />
);
