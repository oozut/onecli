import type { Metadata } from "next";
import { LearnedPathsPageBody } from "./_components/learned-paths-page-body";

export const metadata: Metadata = { title: "Learned paths" };

interface Props {
  params: Promise<{ orgId: string }>;
}

/** Settings > Organization > Rules > All learned paths. */
export default async function LearnedPathsSettingsPage({ params }: Props) {
  const { orgId } = await params;
  return <LearnedPathsPageBody orgId={orgId} />;
}
