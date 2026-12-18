"use client";

import { useState } from "react";
import { Download, Search, ShieldCheck, Trash2, Upload } from "lucide-react";
import { Badge } from "@onecli/ui/components/badge";
import { Button } from "@onecli/ui/components/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@onecli/ui/components/alert-dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@onecli/ui/components/input-group";
import { Skeleton } from "@onecli/ui/components/skeleton";
import { Switch } from "@onecli/ui/components/switch";
import type { PermissionLevel } from "@/lib/api/v2-services";
import type { ServiceRule, ServiceRuleBook } from "@/lib/api/v2-service-rules";
import { useMe } from "@/hooks/use-me";
import {
  useChangeServiceRule,
  useDeleteServiceRule,
  useExportServiceRules,
  useServiceRules,
} from "@/hooks/use-service-rules";
import { RequestIdLine } from "@/lib/components/request-id-line";
import { isNotYours, requestIdOf } from "@/lib/screens/refusals";
import { ScreenError } from "@/lib/screens/screen-error";
import { LevelControl } from "./level-control";
import {
  filterServiceRules,
  isFiltering,
  levelBody,
  levelOf,
  rateLimitText,
  RULE_LEVEL_WORDS,
  scopeText,
  targetsText,
} from "./service-rules-words";
import { ImportServiceRulesDialog } from "./service-rules-import";

/** The file an export writes, named after the day it was taken. */
const download = (book: ServiceRuleBook) => {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(book, null, 2)], {
      type: "application/json",
    }),
  );
  const link = window.document.createElement("a");
  link.href = url;
  link.download = `onecli-service-rules-${book["x-onecli-rule-book"].exportedAt.slice(0, 10)}.json`;
  link.click();
  // Revoked once the click has been handled; revoking synchronously can
  // cancel the download in Firefox and Safari.
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
};

/** A change to one of the service's rules, waiting to be confirmed. */
type Change =
  | { kind: "level"; rule: ServiceRule; level: PermissionLevel }
  | { kind: "enabled"; rule: ServiceRule; enabled: boolean }
  | { kind: "delete"; rule: ServiceRule };

const LEVEL_FILTERS: (PermissionLevel | null)[] = [
  null,
  "allow",
  "ask",
  "never",
];

const changeWords = (change: Change) => {
  const name = change.rule.name;
  switch (change.kind) {
    case "level": {
      const word = RULE_LEVEL_WORDS[change.level].toLowerCase();
      const limit = rateLimitText(change.rule);
      let kept = "";
      if (change.level !== "allow" && limit !== null) {
        kept = ` Its limit (${limit}) is kept and applies again when allowed.`;
      }
      return {
        title: `Make ${name} ${word}?`,
        body: `Its level becomes ${word} from each agent's next request. The strictest rule still wins.${kept}`,
        action: `Make ${word}`,
        busy: "Saving…",
      };
    }
    case "enabled":
      return change.enabled
        ? {
            title: `Switch on ${name}?`,
            body: "It applies again from each agent's next request.",
            action: "Switch on",
            busy: "Switching on…",
          }
        : {
            title: `Switch off ${name}?`,
            body: "It stops applying from each agent's next request. Each service's permission still decides.",
            action: "Switch off",
            busy: "Switching off…",
          };
    case "delete":
      return {
        title: `Delete ${name}?`,
        body: "It stops applying from each agent's next request. This cannot be undone.",
        action: "Delete",
        busy: "Deleting…",
      };
  }
};

const problemOf = (failure: unknown) =>
  failure instanceof Error
    ? { message: failure.message, requestId: requestIdOf(failure) }
    : { message: "That change could not be saved.", requestId: null };

/**
 * One service's rules: the organization rules that decide requests for its
 * hosts and paths, and the rules naming the service itself, each with the
 * gateway's level — allow, ask first or refuse — changeable here by an
 * organization admin. Also the service's rule book: its path rules exported
 * as a file and imported back for this vault.
 */
export const ServiceRules = ({
  orgId,
  serviceId,
  serviceName,
  embedded = false,
}: {
  orgId: string;
  serviceId: string;
  serviceName: string;
  /** Inside a service's Manage sheet: drawn under the permissions, without
   *  the page section's spacing. */
  embedded?: boolean;
}) => {
  const view = useServiceRules(serviceId);
  const me = useMe();
  const changeRule = useChangeServiceRule();
  const deleteRule = useDeleteServiceRule();
  const exportRules = useExportServiceRules(serviceId);
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<PermissionLevel | null>(null);
  const [change, setChange] = useState<Change | null>(null);
  const [problem, setProblem] = useState<{
    message: string;
    requestId: string | null;
  } | null>(null);
  const [importing, setImporting] = useState(false);
  const [exportProblem, setExportProblem] = useState<string | null>(null);

  const role = me.data?.organizations.find((one) => one.id === orgId)?.role;
  const isAdmin = role === "owner" || role === "admin";
  const busy = changeRule.isPending || deleteRule.isPending;

  const clearFilter = () => {
    setQuery("");
    setLevel(null);
  };

  const takeExport = async () => {
    setExportProblem(null);
    try {
      download(await exportRules.mutateAsync());
    } catch (failure) {
      setExportProblem(
        failure instanceof Error ? failure.message : "Export failed.",
      );
    }
  };

  const send = () => {
    if (!change || busy) return;
    setProblem(null);
    let run: Promise<unknown>;
    if (change.kind === "level") {
      run = changeRule.mutateAsync({
        id: change.rule.id,
        name: change.rule.name,
        body: levelBody(change.level),
        done: `Rule changed: ${RULE_LEVEL_WORDS[change.level].toLowerCase()}`,
      });
    } else if (change.kind === "enabled") {
      run = changeRule.mutateAsync({
        id: change.rule.id,
        name: change.rule.name,
        body: { enabled: change.enabled },
        done: change.enabled ? "Rule switched on" : "Rule switched off",
      });
    } else {
      run = deleteRule.mutateAsync({
        id: change.rule.id,
        name: change.rule.name,
      });
    }
    run
      .then(() => {
        changeRule.reset();
        deleteRule.reset();
        setChange(null);
      })
      .catch((failure) => setProblem(problemOf(failure)));
  };

  const rules = view.data?.rules ?? [];
  const shown = filterServiceRules(rules, { query, level });
  const filtering = isFiltering({ query, level });
  const words = change ? changeWords(change) : null;
  const limit = rateLimitText;
  const exportable = rules.some((rule) =>
    rule.targets.some(
      (target) => target.kind === "network" && target.hostPattern !== null,
    ),
  );

  return (
    <section
      className={
        embedded
          ? "flex flex-col gap-3 border-t px-6 py-5"
          : "flex flex-col gap-3"
      }
      aria-labelledby="service-rules-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <ShieldCheck
            aria-hidden="true"
            className="text-muted-foreground mt-0.5"
          />
          <div className="flex flex-col gap-0.5">
            <h2 id="service-rules-heading" className="font-medium">
              Rules
            </h2>
            <p className="text-muted-foreground text-xs">
              The rules that decide requests for this service
              {view.data && view.data.service.hosts.length > 0
                ? ` (${view.data.service.hosts.join(", ")})`
                : ""}
              . The strictest one wins.
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void takeExport()}
            disabled={view.isPending || exportRules.isPending || !exportable}
            title={
              !exportable
                ? "No path rules to export yet"
                : "Download this service's rule book"
            }
          >
            <Download aria-hidden="true" />
            Export
          </Button>
          {isAdmin ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setImporting(true)}
            >
              <Upload aria-hidden="true" />
              Import
            </Button>
          ) : null}
        </div>
      </div>

      {exportProblem === null ? null : (
        <p role="alert" className="text-destructive text-sm">
          {exportProblem}
        </p>
      )}

      {view.isPending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <span className="sr-only">Loading the rules</span>
          {[0, 1].map((n) => (
            <Skeleton key={n} className="h-12 w-full" />
          ))}
        </div>
      ) : view.isError ? (
        isNotYours(view.error) ? (
          <p className="text-muted-foreground text-sm">
            These rules are not yours to read.
          </p>
        ) : (
          <ScreenError
            title="Could not load the rules"
            requestId={requestIdOf(view.error)}
            onRetry={() => void view.refetch()}
            retrying={view.isFetching}
          />
        )
      ) : rules.length === 0 ? (
        <p className="text-muted-foreground rounded-lg border p-4 text-sm">
          No rule decides this service&apos;s requests yet. Path rules that
          match its hosts, from Learned paths or the Rules screen, appear here,
          ready to allow, ask first or refuse.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <InputGroup className="h-8 max-w-sm flex-1">
              <InputGroupAddon>
                <Search aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                placeholder="Search rules"
                aria-label="Search rules"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </InputGroup>
            <div
              role="group"
              aria-label="Filter by level"
              className="flex flex-wrap gap-1"
            >
              {LEVEL_FILTERS.map((option) => (
                <Button
                  key={option ?? "all"}
                  type="button"
                  size="xs"
                  variant={level === option ? "secondary" : "ghost"}
                  aria-pressed={level === option}
                  onClick={() => setLevel(option)}
                >
                  {option === null ? "All levels" : RULE_LEVEL_WORDS[option]}
                </Button>
              ))}
            </div>
            {filtering ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={clearFilter}
              >
                Clear
              </Button>
            ) : null}
          </div>
          <p className="text-muted-foreground text-xs" aria-live="polite">
            {filtering
              ? `Showing ${shown.length} of ${rules.length} rule${rules.length === 1 ? "" : "s"}`
              : `${rules.length} rule${rules.length === 1 ? "" : "s"}`}
          </p>
          {shown.length === 0 ? (
            <p className="text-muted-foreground rounded-lg border p-4 text-sm">
              No rule matches this search.
            </p>
          ) : (
            <ul className="bg-card divide-y rounded-lg border">
              {shown.map((rule) => {
                const ruleLevel = levelOf(rule);
                const limitText = limit(rule);
                return (
                  <li
                    key={rule.id}
                    className={`flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between ${
                      rule.enabled ? "" : "opacity-60"
                    }`}
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-medium">
                          {rule.name}
                        </span>
                        <Badge variant={ruleLevel}>
                          {RULE_LEVEL_WORDS[ruleLevel]}
                        </Badge>
                        {rule.enabled ? null : (
                          <Badge variant="outline">Off</Badge>
                        )}
                        {limitText === null ? null : (
                          <>
                            <span className="text-muted-foreground text-xs tabular-nums">
                              {limitText}
                            </span>
                            {ruleLevel === "allow" ? null : (
                              <span className="text-muted-foreground text-xs">
                                stored, not applied
                              </span>
                            )}
                          </>
                        )}
                      </div>
                      <span
                        className="text-muted-foreground truncate font-mono text-xs"
                        title={targetsText(rule)}
                      >
                        {targetsText(rule)}
                      </span>
                      {scopeText(rule) === null ? null : (
                        <span className="text-muted-foreground text-xs">
                          {scopeText(rule)}
                        </span>
                      )}
                      {rule.description ? (
                        <span className="text-muted-foreground text-xs">
                          {rule.description}
                        </span>
                      ) : null}
                    </div>
                    {isAdmin ? (
                      <div className="flex shrink-0 items-center gap-2">
                        <LevelControl
                          label={`What ${rule.name} does`}
                          value={ruleLevel}
                          words={RULE_LEVEL_WORDS}
                          onValueChange={(next) => {
                            if (next !== ruleLevel) {
                              setProblem(null);
                              setChange({ kind: "level", rule, level: next });
                            }
                          }}
                          disabled={busy}
                        />
                        <Switch
                          checked={rule.enabled}
                          aria-label={`${rule.name} on`}
                          disabled={busy}
                          onCheckedChange={(enabled) => {
                            setProblem(null);
                            setChange({ kind: "enabled", rule, enabled });
                          }}
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Delete ${rule.name}`}
                          disabled={busy}
                          onClick={() => {
                            setProblem(null);
                            setChange({ kind: "delete", rule });
                          }}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {isAdmin ? null : (
            <p className="text-muted-foreground text-xs">
              Only an organization admin can change these rules.
            </p>
          )}
        </>
      )}

      <AlertDialog
        open={change !== null}
        onOpenChange={(open) => {
          if (open || busy) return;
          setProblem(null);
          setChange(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{words?.title}</AlertDialogTitle>
            <AlertDialogDescription>{words?.body}</AlertDialogDescription>
          </AlertDialogHeader>
          {problem ? (
            <p role="alert" className="text-destructive text-sm">
              {problem.message}
              <RequestIdLine requestId={problem.requestId} />
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={change?.kind === "delete" ? "destructive" : "default"}
              disabled={busy}
              onClick={(event) => {
                // Stay open until the API answers: a refusal shows here.
                event.preventDefault();
                send();
              }}
            >
              {busy ? words?.busy : words?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ImportServiceRulesDialog
        serviceId={serviceId}
        serviceName={serviceName}
        open={importing}
        onOpenChange={setImporting}
      />
    </section>
  );
};
