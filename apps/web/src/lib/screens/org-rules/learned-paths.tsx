"use client";

import { useState } from "react";
import { Ban, Check, Download, Hand, Radar, Upload } from "lucide-react";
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
import type {
  LearnedPath,
  LearnedPathAction,
  LearningDocument,
} from "@/lib/api/v2-learning";
import {
  useAcceptLearnedPath,
  useExportLearning,
  useLearnedPaths,
} from "@/hooks/use-v2-learning";
import { requestIdOf } from "@/lib/screens/refusals";
import {
  filterLearnedPaths,
  isFilteringLearnedPaths,
  learnedDomains,
  learnedServices,
} from "./learned-path-filter";
import { LearnedPathFilterBar } from "./learned-path-filter-bar";
import { ImportLearningDialog } from "./learning-import";

/** The file an export writes, named after the day it was taken. */
const download = (document: LearningDocument) => {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(document, null, 2)], {
      type: "application/json",
    }),
  );
  const link = window.document.createElement("a");
  link.href = url;
  link.download = `onecli-learning-${document.exportedAt.slice(0, 10)}.json`;
  link.click();
  // Revoked once the click has been handled; revoking synchronously can
  // cancel the download in Firefox and Safari.
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
};

/** How many suggestions are drawn: the busiest ungoverned paths. */
const SHOWN = 8;

const DAYS = 30;

/**
 * The one proposal every learned path makes: someone is asked before a path
 * the agents discovered is used. Allow and Never stay one click away; a
 * heuristic never decides.
 */
const PROPOSED: LearnedPathAction = "ask";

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
    {(["ask", "allow", "block"] as const).map((action) => {
      const Icon = ACTION_ICON[action];
      return (
        <Button
          key={action}
          variant={action === PROPOSED ? "outline" : "ghost"}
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
 * The section always draws its header and the Export/Import controls; the
 * suggestion table appears only when there is an ungoverned path.
 */
export const LearnedPaths = () => {
  const learned = useLearnedPaths({ days: DAYS });
  const accept = useAcceptLearnedPath();
  const exportLearning = useExportLearning();
  const [busy, setBusy] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [domain, setDomain] = useState<string | null>(null);
  const [service, setService] = useState<string | null>(null);

  const allPaths = learned.data?.data ?? [];
  const ungoverned = allPaths.filter((path) => path.governedBy === null);
  const domains = learnedDomains(allPaths);
  const services = learnedServices(allPaths);
  const filter = { domain, service };
  const suggestions = filterLearnedPaths(ungoverned, filter).slice(0, SHOWN);
  const filtering = isFilteringLearnedPaths(filter);

  const takeExport = async () => {
    setTransferError(null);
    try {
      download(await exportLearning.mutateAsync({ days: DAYS }));
    } catch (failure) {
      setTransferError(
        failure instanceof Error ? failure.message : "Export failed.",
      );
    }
  };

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
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <Radar aria-hidden="true" className="text-muted-foreground mt-0.5" />
          <div className="flex flex-col gap-0.5">
            <h2 className="font-medium">Learned paths</h2>
            <p className="text-muted-foreground text-xs">
              The paths agents requested over the last {DAYS} days, as patterns.
              None of these has a rule yet: accepting one makes agents ask first
              before using it, or keep the whole span in a file.
            </p>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={exportLearning.isPending}
            onClick={() => void takeExport()}
          >
            <Download aria-hidden="true" />
            Export
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setImporting(true)}
          >
            <Upload aria-hidden="true" />
            Import
          </Button>
        </div>
      </div>
      {transferError === null ? null : (
        <p className="text-destructive text-xs" role="alert">
          {transferError}
        </p>
      )}
      {learned.isPending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <span className="sr-only">Loading the learned paths</span>
          <Skeleton className="h-24 w-full" />
        </div>
      ) : learned.isError ? (
        <p className="text-muted-foreground text-xs">
          The learned paths could not be read. Import and export are still
          available.
        </p>
      ) : ungoverned.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          No ungoverned paths in the last {DAYS} days.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <LearnedPathFilterBar
              domains={domains}
              services={services}
              filter={filter}
              onChange={(next) => {
                setDomain(next.domain);
                setService(next.service);
              }}
            />
            {filtering ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setDomain(null);
                  setService(null);
                }}
              >
                Clear
              </Button>
            ) : null}
            <span className="text-muted-foreground text-xs">
              Showing {suggestions.length} of {ungoverned.length} ungoverned
              paths
            </span>
          </div>
          {suggestions.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              No ungoverned paths match these filters.
            </p>
          ) : (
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
                    const serviceNames = (path.services ?? [])
                      .map((one) => one.name)
                      .join(", ");
                    return (
                      <TableRow key={path.key}>
                        <TableCell className="max-w-80 pl-4">
                          <span
                            className="block truncate font-mono text-xs"
                            title={`${path.host}${path.pathPattern}`}
                          >
                            <span className="text-muted-foreground">
                              {path.host}
                            </span>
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
          )}
        </div>
      )}
      {accept.isError ? (
        <p className="text-destructive text-xs" role="alert">
          Could not make that rule: {accept.error.message}
          {requestIdOf(accept.error) === null
            ? ""
            : ` (request ${requestIdOf(accept.error)})`}
        </p>
      ) : null}
      <ImportLearningDialog open={importing} onOpenChange={setImporting} />
    </section>
  );
};
