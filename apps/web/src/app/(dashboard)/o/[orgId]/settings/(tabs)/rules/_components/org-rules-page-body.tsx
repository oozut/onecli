"use client";

import { OrgRulesPage } from "@/lib/screens/org-rules/org-rules-page";

export interface OrgRulesPageBodyProps {
  orgId: string;
}

/** The organization's rules under their place in Settings. */
export const OrgRulesPageBody = ({ orgId }: OrgRulesPageBodyProps) => (
  <div className="flex flex-1 flex-col gap-4">
    <OrgRulesPage orgId={orgId} />
  </div>
);
