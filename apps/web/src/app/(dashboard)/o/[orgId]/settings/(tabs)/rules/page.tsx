import type { Metadata } from "next";
import { OrgRulesPageBody } from "./_components/org-rules-page-body";

export const metadata: Metadata = { title: "Organization rules" };

interface Props {
  params: Promise<{ orgId: string }>;
}

/** Settings > Organization > Rules, on `/v2/org/rules`. */
export default async function RulesPage({ params }: Props) {
  const { orgId } = await params;
  return <OrgRulesPageBody orgId={orgId} />;
}
