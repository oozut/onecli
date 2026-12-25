"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Download, Radar, Search, Upload } from "lucide-react";
import { Button } from "@onecli/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@onecli/ui/components/input-group";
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
import { learnedPathsPath } from "@/lib/navigation";
import {
  filterLearnedPaths,
  isFilteringLearnedPaths,
  learnedDomains,
  learnedServices,
} from "./learned-path-filter";
import { LearnedPathFilterBar } from "./learned-path-filter-bar";
import {
  capLearnedPathGroups,
  learnedPathGroups,
  matchingLearnedPaths,
  type LearnedPathGrouping,
} from "./learned-path-groups";
import {
  GovernorSummary,
  LearnedPathActions,
  OutcomeSummary,
  PathSummary,
  SeenSummary,
} from "./learned-path-parts";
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

/** How many suggestions or applied paths the top-level view draws. */
const SHOWN = 8;

const DAYS = 30;

const countText = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;

/**
 * Settings > Organization > Rules, above the rules: what the last 30 days of
 * gateway requests say the agents really do, as patterns. The busiest paths
 * without a rule are shown first, one click writes the rule; paths a rule
 * already decides are grouped by the key or app that carried them or by
 * domain. The full list lives on its own page.
 */
export const LearnedPaths = ({ orgId }: { orgId: string }) => {
  const learned = useLearnedPaths({ days: DAYS });
  const accept = useAcceptLearnedPath();
  const exportLearning = useExportLearning();
  const [busy, setBusy] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [domain, setDomain] = useState<string | null>(null);
  const [service, setService] = useState<string | null>(null);
  const [grouping, setGrouping] = useState<LearnedPathGrouping>("key");

  const allPaths = learned.data?.data ?? [];
  const ungoverned = allPaths.filter((path) => path.governedBy === null);
  const applied = allPaths.filter((path) => path.governedBy !== null);
  const domains = learnedDomains(allPaths);
  const services = learnedServices(allPaths);
  const filter = { domain, service };
  const search = (next: string) => {
    setQuery(next);
    setDomain(null);
    setService(null);
  };
  const narrow = (next: { domain: string | null; service: string | null }) => {
    setDomain(next.domain);
    setService(next.service);
    setQuery("");
  };
  const searchedUngoverned = matchingLearnedPaths(
    filterLearnedPaths(ungoverned, filter),
    query,
  );
  const searchedApplied = matchingLearnedPaths(
    filterLearnedPaths(applied, filter),
    query,
  );
  const suggestions = searchedUngoverned.slice(0, SHOWN);
  const appliedGroups = capLearnedPathGroups(
    learnedPathGroups(searchedApplied, grouping),
    SHOWN,
  );
  const appliedShown = appliedGroups.reduce(
    (sum, group) => sum + group.shown,
    0,
  );
  const filtering = isFilteringLearnedPaths(filter) || query.trim().length > 0;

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
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-center gap-2">
          <Radar
            aria-hidden="true"
            className="text-muted-foreground size-4 shrink-0"
          />
          <h2 className="shrink-0 font-medium">Learned paths</h2>
          <p
            className="text-muted-foreground min-w-0 text-xs"
            title={`Paths agents requested over the last ${DAYS} days, as patterns. Accepting a path makes agents ask first before using it. Export keeps the whole span in a file. Paths a rule already decides are grouped below.`}
          >
            Last {DAYS} days · accepting a path makes agents ask first
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <Button asChild variant="outline" size="sm">
            <Link href={learnedPathsPath(orgId)}>
              <ArrowUpRight aria-hidden="true" />
              All learned paths
            </Link>
          </Button>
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
      ) : allPaths.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          No learned paths in the last {DAYS} days.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <InputGroup className="h-8 w-full min-w-0 sm:max-w-sm sm:flex-1">
              <InputGroupAddon>
                <Search aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                placeholder="Search paths, domains, keys or apps"
                aria-label="Search paths, domains, keys or apps"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={query}
                onChange={(event) => search(event.target.value)}
              />
            </InputGroup>
            <LearnedPathFilterBar
              domains={domains}
              services={services}
              filter={filter}
              onChange={narrow}
            />
            {filtering ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setDomain(null);
                  setService(null);
                }}
              >
                Clear
              </Button>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">Not applied yet</h3>
              {ungoverned.length === 0 ? null : (
                <span className="text-muted-foreground text-xs">
                  Showing {suggestions.length} of {ungoverned.length} ungoverned
                  paths
                </span>
              )}
            </div>
            {ungoverned.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                No ungoverned paths in the last {DAYS} days.
              </p>
            ) : suggestions.length === 0 ? (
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
                    {suggestions.map((path) => (
                      <TableRow key={path.key}>
                        <TableCell className="max-w-80 pl-4">
                          <PathSummary path={path} />
                        </TableCell>
                        <TableCell className="text-xs whitespace-nowrap">
                          <SeenSummary path={path} />
                        </TableCell>
                        <TableCell className="text-xs">
                          <OutcomeSummary path={path} />
                        </TableCell>
                        <TableCell className="pr-4">
                          <LearnedPathActions
                            path={path}
                            busy={busy}
                            onTake={take}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium">Already applied</h3>
                <div
                  role="group"
                  aria-label="Group applied paths by"
                  className="flex flex-wrap gap-1"
                >
                  {(["key", "domain"] as const).map((option) => (
                    <Button
                      key={option}
                      type="button"
                      size="xs"
                      variant={grouping === option ? "secondary" : "ghost"}
                      aria-pressed={grouping === option}
                      onClick={() => setGrouping(option)}
                    >
                      {option === "key" ? "Key or app" : "Domain"}
                    </Button>
                  ))}
                </div>
              </div>
              {applied.length === 0 ? null : (
                <span className="text-muted-foreground text-xs">
                  Showing {appliedShown} of {applied.length} applied paths
                </span>
              )}
            </div>
            {applied.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                No applied paths in the last {DAYS} days.
              </p>
            ) : appliedGroups.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                No applied paths match these filters.
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                {appliedGroups.map((group) => (
                  <div
                    key={group.id}
                    className="bg-card overflow-hidden rounded-lg border"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
                      <h4 className="text-sm font-medium">{group.label}</h4>
                      <span className="text-muted-foreground text-xs">
                        {countText(group.pathCount, "path", "paths")} ·{" "}
                        {countText(group.requests, "request", "requests")}
                        {group.shown < group.pathCount
                          ? ` · showing ${String(group.shown)}`
                          : ""}
                      </span>
                    </div>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="pl-4">Path</TableHead>
                          <TableHead>Seen</TableHead>
                          <TableHead>Outcome</TableHead>
                          <TableHead className="pr-4">Rule</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {group.paths.map((path) => (
                          <TableRow key={path.key}>
                            <TableCell className="max-w-80 pl-4">
                              <PathSummary path={path} />
                            </TableCell>
                            <TableCell className="text-xs whitespace-nowrap">
                              <SeenSummary path={path} />
                            </TableCell>
                            <TableCell className="text-xs">
                              <OutcomeSummary path={path} />
                            </TableCell>
                            <TableCell className="pr-4 text-xs">
                              <GovernorSummary path={path} />
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ))}
              </div>
            )}
          </div>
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
