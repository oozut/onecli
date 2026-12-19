"use client";

import { Ban, Check, Hand } from "lucide-react";
import { Badge } from "@onecli/ui/components/badge";
import { Button } from "@onecli/ui/components/button";
import type { LearnedPath, LearnedPathAction } from "@/lib/api/v2-learning";

/** The one proposal every learned path makes: ask a person before using it. */
export const PROPOSED_ACTION: LearnedPathAction = "ask";

const ACTION_ICON = { allow: Check, ask: Hand, block: Ban } as const;
const ACTION_LABEL: Record<LearnedPathAction, string> = {
  allow: "Allow",
  ask: "Ask first",
  block: "Never",
};

const SINCE_DAYS = (minutes: number): number => Math.round(minutes / 1440);

/** "3 min ago", "2 h ago", "4 d ago". */
export const since = (iso: string): string => {
  const then = new Date(iso).getTime();
  const minutes = Math.max(1, Math.round((Date.now() - then) / 60_000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${SINCE_DAYS(hours * 60)} d ago`;
};

/** "12 requests · 4 paths · GET, POST". */
export const seenLine = (path: LearnedPath): string =>
  [
    `${path.requests} request${path.requests === 1 ? "" : "s"}`,
    `${path.distinctPaths} path${path.distinctPaths === 1 ? "" : "s"}`,
    path.methods.join(", "),
  ].join(" · ");

/** What the requests of one pattern did, when it is more than "all allowed". */
export const outcomeLine = (path: LearnedPath): string | null => {
  const { blocked, approval, rateLimited, unknown } = path.results;
  const parts: string[] = [];
  if (approval > 0) parts.push(`${approval} asked`);
  if (blocked > 0) parts.push(`${blocked} refused`);
  if (rateLimited > 0) parts.push(`${rateLimited} rate-limited`);
  if (unknown > 0) parts.push(`${unknown} unrecorded`);
  return parts.length > 0 ? parts.join(" · ") : null;
};

/** The host, pattern, example and carrying services of one learned path. */
export const PathSummary = ({ path }: { path: LearnedPath }) => {
  const serviceNames = (path.services ?? []).map((one) => one.name).join(", ");
  return (
    <>
      <span
        className="block truncate font-mono text-xs"
        title={`${path.host}${path.pathPattern}`}
      >
        <span className="text-muted-foreground">{path.host}</span>
        {path.pathPattern}
      </span>
      <span
        className="text-muted-foreground block truncate text-xs"
        title={path.examplePath}
      >
        e.g. {path.examplePath}
      </span>
      {serviceNames.length === 0 ? null : (
        <span
          className="text-muted-foreground block truncate text-xs"
          title={serviceNames}
        >
          via {serviceNames}
        </span>
      )}
    </>
  );
};

export const SeenSummary = ({ path }: { path: LearnedPath }) => (
  <>
    {seenLine(path)}
    <span className="text-muted-foreground block">
      last {since(path.lastSeenAt)}
    </span>
  </>
);

export const OutcomeSummary = ({ path }: { path: LearnedPath }) => {
  const outcome = outcomeLine(path);
  return outcome === null ? (
    <Badge variant="allow">
      <Check aria-hidden="true" />
      All allowed
    </Badge>
  ) : (
    <>{outcome}</>
  );
};

export const LearnedPathActions = ({
  path,
  busy,
  onTake,
}: {
  path: LearnedPath;
  busy: string | null;
  onTake: (path: LearnedPath, action: LearnedPathAction) => void;
}) => (
  <div className="flex justify-end gap-1">
    {(["ask", "allow", "block"] as const).map((action) => {
      const Icon = ACTION_ICON[action];
      return (
        <Button
          key={action}
          variant={action === PROPOSED_ACTION ? "outline" : "ghost"}
          size="xs"
          disabled={busy !== null}
          aria-label={`${ACTION_LABEL[action]} ${path.host}${path.pathPattern}`}
          onClick={() => onTake(path, action)}
        >
          <Icon aria-hidden="true" />
          {ACTION_LABEL[action]}
        </Button>
      );
    })}
  </div>
);

/** The level an applied rule gives the path, in the Rules screen's words. */
export const governorLevel = (
  governor: NonNullable<LearnedPath["governedBy"]>,
): { label: string; tone: "allow" | "ask" | "never" } => {
  if (governor.action === "block") return { label: "Refuse", tone: "never" };
  return governor.requireApproval
    ? { label: "Ask first", tone: "ask" }
    : { label: "Allow", tone: "allow" };
};

/** "Applied by <rule>" with the rule's level, for a governed path. */
export const GovernorSummary = ({ path }: { path: LearnedPath }) => {
  const governor = path.governedBy;
  if (governor === null) {
    return <Badge variant="outline">Not applied yet</Badge>;
  }
  const level = governorLevel(governor);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      <Badge variant={level.tone}>{level.label}</Badge>
      <span
        className="text-muted-foreground max-w-56 truncate text-xs"
        title={`Applied by ${governor.ruleName} (${governor.scope} rule)`}
      >
        Applied by {governor.ruleName}
      </span>
    </span>
  );
};
