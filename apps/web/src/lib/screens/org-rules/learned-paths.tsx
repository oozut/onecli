"use client";

import { useState } from "react";
import { Ban, Check, Hand, Radar } from "lucide-react";
import { Badge } from "@onecli/ui/components/badge";
import { Button } from "@onecli/ui/components/button";
import { Skeleton } from "@onecli/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@onecli/ui/components/table";
import { newIdempotencyKey } from "@/lib/api/idempotency-key";
import type { LearnedPath, LearnedPathAction } from "@/lib/api/v2-learning";
import { useAcceptLearnedPath, useLearnedPaths } from "@/hooks/use-v2-learning";
import { requestIdOf } from "@/lib/screens/refusals";

/** How many suggestions are drawn: the busiest ungoverned paths. */
const SHOWN = 8;

const DAYS = 30;

const ACTION_ICON = { allow: Check, ask: Hand, block: Ban } as const;
const ACTION_LABEL: Record<LearnedPathAction, string> = {
  allow: "Allow",
  ask: "Ask first",
  block: "Never",
};

const since = (iso: string): string => {
  const then = new Date(iso).getTime();
  const minutes = Math.max(1, Math.round((Date.now() - then) / 60_000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
};

/** "12 requests · 4 paths · GET, POST". */
const seenLine = (path: LearnedPath): string =>
  [
    `${path.requests} request${path.requests === 1 ? "" : "s"}`,
    `${path.distinctPaths} path${path.distinctPaths === 1 ? "" : "s"}`,
    path.methods.join(", "),
  ].join(" · ");

/** What the requests of one pattern did, when it is more than "all allowed". */
const outcomeLine = (path: LearnedPath): string | null => {
  const { blocked, approval, rateLimited, unknown } = path.results;
  const parts: string[] = [];
  if (approval > 0) parts.push(`${approval} asked`);
  if (blocked > 0) parts.push(`${blocked} refused`);
  if (rateLimited > 0) parts.push(`${rateLimited} rate-limited`);
  if (unknown > 0) parts.push(`${unknown} unrecorded`);
  return parts.length > 0 ? parts.join(" · ") : null;
};

const Actions = ({
  path,
  busy,
  onTake,
}: {
  path: LearnedPath;
  busy: string | null;
  onTake: (path: LearnedPath, action: LearnedPathAction) => void;
}) => (
  <div className="flex justify-end gap-1">
    {(path.suggestion === "ask"
      ? (["ask", "allow", "block"] as const)
      : (["allow", "ask", "block"] as const)
    ).map((action) => {
      const Icon = ACTION_ICON[action];
      return (
        <Button
          key={action}
          variant={action === path.suggestion ? "outline" : "ghost"}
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

/**
 * Settings > Organization > Rules, above the rules: what the last 30 days of
 * gateway requests say the agents really do, as patterns, and which of those
 * no rule decides yet. One click writes the rule — an ordinary organization
 * rule, narrowed to the vaults the path was seen on — so what was learned
 * becomes what the gateway enforces.
 *
 * The section draws nothing until there is something to suggest: an empty or
 * fully governed log leaves the rules table as it was.
 */
export const LearnedPaths = () => {
  const learned = useLearnedPaths({ days: DAYS });
  const accept = useAcceptLearnedPath();
  const [busy, setBusy] = useState<string | null>(null);

  if (learned.isPending) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true">
        <span className="sr-only">Loading the learned paths</span>
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (learned.isError) return null;

  const suggestions = learned.data.data
    .filter((path) => path.governedBy === null)
    .slice(0, SHOWN);
  if (suggestions.length === 0) return null;

  const take = (path: LearnedPath, action: LearnedPathAction) => {
    setBusy(path.key);
    accept.mutate(
      {
        body: {
          hostPattern: path.host,
          pathPattern: path.pathPattern,
          action,
          vaultIds: path.vaultIds,
        },
        idempotencyKey: newIdempotencyKey(),
      },
      { onSettled: () => setBusy(null) },
    );
  };

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-start gap-3">
        <Radar aria-hidden="true" className="text-muted-foreground mt-0.5" />
        <div className="flex flex-col gap-0.5">
          <h2 className="font-medium">Learned paths</h2>
          <p className="text-muted-foreground text-xs">
            The paths agents requested over the last {DAYS} days, as patterns.
            None of these has a rule yet: accept one to make it a rule.
          </p>
        </div>
      </div>
      <div className="bg-card rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Path</TableHead>
              <TableHead>Seen</TableHead>
              <TableHead>Outcome</TableHead>
              <TableHead className="w-56 pr-4">
                <span className="sr-only">Turn into a rule</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {suggestions.map((path) => {
              const outcome = outcomeLine(path);
              return (
                <TableRow key={path.key}>
                  <TableCell className="max-w-80 pl-4">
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
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap">
                    {seenLine(path)}
                    <span className="text-muted-foreground block">
                      last {since(path.lastSeenAt)}
                    </span>
                  </TableCell>
                  <TableCell className="text-xs">
                    {outcome === null ? (
                      <Badge variant="allow">
                        <Check aria-hidden="true" />
                        All allowed
                      </Badge>
                    ) : (
                      outcome
                    )}
                  </TableCell>
                  <TableCell className="pr-4">
                    <Actions path={path} busy={busy} onTake={take} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {accept.isError ? (
        <p className="text-destructive text-xs" role="alert">
          Could not make that rule: {accept.error.message}
          {requestIdOf(accept.error) === null
            ? ""
            : ` (request ${requestIdOf(accept.error)})`}
        </p>
      ) : null}
    </section>
  );
};
