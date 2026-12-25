"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Search } from "lucide-react";
import { Button } from "@onecli/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@onecli/ui/components/input-group";
import { SettingsLine } from "@/lib/screens/settings/settings-line";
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
import { screenPath } from "@/lib/navigation";
import { requestIdOf } from "@/lib/screens/refusals";
import { ScreenError } from "@/lib/screens/screen-error";
import {
  filterLearnedPaths,
  learnedDomains,
  learnedServices,
} from "./learned-path-filter";
import { LearnedPathFilterBar } from "./learned-path-filter-bar";
import {
  LEARNED_GROUPING_LABEL,
  LEARNED_STATUS_LABEL,
  learnedPathGroups,
  matchingLearnedPaths,
  matchesLearnedPathStatus,
  type LearnedPathGrouping,
  type LearnedPathStatus,
} from "./learned-path-groups";
import {
  GovernorSummary,
  LearnedPathActions,
  OutcomeSummary,
  PathSummary,
  SeenSummary,
} from "./learned-path-parts";

const DAYS = 30;

const STATUSES: readonly LearnedPathStatus[] = ["all", "unapplied", "applied"];
const GROUPINGS: readonly LearnedPathGrouping[] = ["key", "domain"];

const countText = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;

/**
 * Settings > Organization > Rules > All learned paths: every path the last
 * 30 days of requests formed, filterable by status, domain, key or app and
 * words, and grouped either by the key or app that carried it or by domain.
 * The busiest groups and paths come first, and a path no rule decides can
 * become a rule here in one click like on the Rules screen.
 */
export const LearnedPathsPage = ({ orgId }: { orgId: string }) => {
  const learned = useLearnedPaths({ days: DAYS });
  const accept = useAcceptLearnedPath();
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<LearnedPathStatus>("all");
  const [domain, setDomain] = useState<string | null>(null);
  const [service, setService] = useState<string | null>(null);
  const [grouping, setGrouping] = useState<LearnedPathGrouping>("key");

  const allPaths = learned.data?.data ?? [];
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
  const typed = matchingLearnedPaths(
    filterLearnedPaths(allPaths, filter),
    query,
  );
  const counts: Record<LearnedPathStatus, number> = {
    all: typed.length,
    unapplied: typed.filter((path) =>
      matchesLearnedPathStatus(path, "unapplied"),
    ).length,
    applied: typed.filter((path) => matchesLearnedPathStatus(path, "applied"))
      .length,
  };
  const shown = typed.filter((path) => matchesLearnedPathStatus(path, status));
  const groups = learnedPathGroups(shown, grouping);
  const filtering =
    query.trim() !== "" ||
    status !== "all" ||
    domain !== null ||
    service !== null;

  const clear = () => {
    setQuery("");
    setStatus("all");
    setDomain(null);
    setService(null);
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
    <div className="flex flex-1 flex-col gap-4">
      <SettingsLine
        action={
          <Button asChild variant="outline" size="sm">
            <Link href={screenPath(orgId, "settings/rules")}>
              <ArrowLeft aria-hidden="true" />
              Back to rules
            </Link>
          </Button>
        }
      >
        Every path agents requested over the last {DAYS} days, as patterns.
        Search by path, domain, key or app, and filter by whether a rule already
        decides it; group the list by the key or app or by domain. The busiest
        groups and paths come first.
      </SettingsLine>

      {learned.isPending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <span className="sr-only">Loading the learned paths</span>
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} className="h-12 w-full" />
          ))}
        </div>
      ) : learned.isError ? (
        <ScreenError
          title="Could not load the learned paths"
          requestId={requestIdOf(learned.error)}
          onRetry={() => void learned.refetch()}
          retrying={learned.isFetching}
        />
      ) : allPaths.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border p-4 text-sm">
          No learned paths in the last {DAYS} days.
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-2">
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
                <Button variant="ghost" size="sm" onClick={clear}>
                  Clear
                </Button>
              ) : null}
              <span
                className="text-muted-foreground text-xs"
                aria-live="polite"
              >
                Showing {shown.length} of {allPaths.length} paths
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="group"
                aria-label="Filter by status"
                className="flex flex-wrap gap-1"
              >
                {STATUSES.map((option) => (
                  <Button
                    key={option}
                    type="button"
                    size="xs"
                    variant={status === option ? "secondary" : "ghost"}
                    aria-pressed={status === option}
                    onClick={() => setStatus(option)}
                  >
                    {LEARNED_STATUS_LABEL[option]} ({counts[option]})
                  </Button>
                ))}
              </div>
              <div
                role="group"
                aria-label="Group paths by"
                className="flex flex-wrap gap-1"
              >
                {GROUPINGS.map((option) => (
                  <Button
                    key={option}
                    type="button"
                    size="xs"
                    variant={grouping === option ? "secondary" : "ghost"}
                    aria-pressed={grouping === option}
                    onClick={() => setGrouping(option)}
                  >
                    {LEARNED_GROUPING_LABEL[option]}
                  </Button>
                ))}
              </div>
            </div>
          </div>

          {groups.length === 0 ? (
            <p className="text-muted-foreground rounded-lg border p-4 text-sm">
              No learned paths match these filters.
            </p>
          ) : (
            <div className="flex flex-col gap-4">
              {groups.map((group) => (
                <section key={group.id} aria-label={group.label}>
                  <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2">
                    <h3 className="text-sm font-medium">{group.label}</h3>
                    <span className="text-muted-foreground text-xs">
                      {countText(group.pathCount, "path", "paths")} ·{" "}
                      {countText(group.requests, "request", "requests")} ·{" "}
                      {group.applied} applied · {group.unapplied} not applied
                    </span>
                  </div>
                  <div className="bg-card overflow-hidden rounded-lg border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="pl-4">Path</TableHead>
                          <TableHead>Seen</TableHead>
                          <TableHead>Outcome</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="w-56 pr-4">
                            <span className="sr-only">Turn into a rule</span>
                          </TableHead>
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
                            <TableCell className="text-xs">
                              <GovernorSummary path={path} />
                            </TableCell>
                            <TableCell className="pr-4">
                              {path.governedBy === null ? (
                                <LearnedPathActions
                                  path={path}
                                  busy={busy}
                                  onTake={take}
                                />
                              ) : null}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </section>
              ))}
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
        </>
      )}
    </div>
  );
};
