"use client";

import { useState } from "react";
import { Plus, Search } from "lucide-react";
import { SettingsLine } from "@/lib/screens/settings/settings-line";
import { Button } from "@onecli/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@onecli/ui/components/input-group";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@onecli/ui/components/empty";
import { useOrgRules } from "@/hooks/use-v2-org-rules";
import { useVaultNames } from "@/hooks/use-v2-activity";
import type { OrgRule } from "@/lib/api/v2-org-rules";
import { isNotYours, requestIdOf } from "@/lib/screens/refusals";
import { ScreenError } from "@/lib/screens/screen-error";
import { ScreenNotFound } from "@/lib/screens/screen-not-found";
import { ConfirmRuleChange, type RuleChange } from "./confirm-rule-change";
import { LearnedPaths } from "./learned-paths";
import { OrgRulesListSkeleton } from "./org-rules-list-skeleton";
import { OrgRulesTable } from "./org-rules-table";
import {
  filterRules,
  isFilteringRules,
  NO_RULE_FILTER,
  RULE_FILTER_LABEL,
  type RuleFilter,
} from "./rule-filter";
import { RuleDialog } from "./rule-dialog";
import { RULES_LINE, type Does } from "./rule-words";

const LEVEL_FILTERS: (Does | null)[] = [null, "allow", "ask", "never"];

/** Which dialog is open: none, a new rule, or one rule's edit. */
type Editing = { rule: OrgRule | null; key: number } | null;

/**
 * Settings > Organization > Rules, on `/v2/org/rules`. Who may see it is
 * the API's answer: a person it refuses sees "not found", the same as an
 * id that does not exist.
 */
export const OrgRulesPage = ({ orgId }: { orgId: string }) => {
  const rules = useOrgRules();
  const vaults = useVaultNames();
  const vaultNames = new Map(
    (vaults.data ?? []).map(({ id, name }) => [id, name]),
  );
  const [editing, setEditing] = useState<Editing>(null);
  const [change, setChange] = useState<RuleChange | null>(null);
  const [filter, setFilter] = useState<RuleFilter>(NO_RULE_FILTER);
  // A new key per open, so each dialog starts from its own rule.
  const [opened, setOpened] = useState(0);

  const open = (rule: OrgRule | null) => {
    setOpened((n) => n + 1);
    setEditing({ rule, key: opened + 1 });
  };

  if (rules.isError && isNotYours(rules.error)) return <ScreenNotFound />;

  const newRule = (
    <Button onClick={() => open(null)}>
      <Plus aria-hidden="true" />
      New rule
    </Button>
  );

  const body = () => {
    if (rules.isPending)
      return (
        <div aria-busy="true">
          <span className="sr-only">Loading the rules</span>
          <OrgRulesListSkeleton />
        </div>
      );
    if (rules.isError)
      return (
        <ScreenError
          title="Could not load the rules"
          requestId={requestIdOf(rules.error)}
          onRetry={() => void rules.refetch()}
          retrying={rules.isFetching}
        />
      );
    if (rules.data.data.length === 0)
      return (
        <Empty className="bg-card rounded-lg border">
          <EmptyHeader>
            <EmptyTitle>No organization rules</EmptyTitle>
            <EmptyDescription>
              Each service&apos;s permission decides on its own.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>{newRule}</EmptyContent>
        </Empty>
      );
    const all = rules.data.data;
    const shown = filterRules(all, filter, vaultNames);
    const filtering = isFilteringRules(filter);
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="h-8 w-full min-w-0 sm:max-w-sm sm:flex-1">
            <InputGroupAddon>
              <Search aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              placeholder="Search rules"
              aria-label="Search rules"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={filter.query}
              onChange={(event) =>
                setFilter((last) => ({ ...last, query: event.target.value }))
              }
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
                variant={filter.does === option ? "secondary" : "ghost"}
                aria-pressed={filter.does === option}
                onClick={() => setFilter((last) => ({ ...last, does: option }))}
              >
                {option === null ? "All levels" : RULE_FILTER_LABEL[option]}
              </Button>
            ))}
          </div>
          {filtering ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setFilter(NO_RULE_FILTER)}
            >
              Clear
            </Button>
          ) : null}
          {filtering ? (
            <span className="text-muted-foreground text-xs" aria-live="polite">
              Showing {shown.length} of {all.length} rules
            </span>
          ) : null}
        </div>
        {shown.length === 0 ? (
          <p className="text-muted-foreground rounded-lg border p-4 text-sm">
            No rule matches this search.
          </p>
        ) : (
          <OrgRulesTable
            vaultNames={vaultNames}
            rules={shown}
            onEdit={(rule) => open(rule)}
            onChange={setChange}
          />
        )}
        <p className="text-muted-foreground text-xs">
          Changes apply on each agent&apos;s next request.
        </p>
      </div>
    );
  };

  return (
    <div className="flex flex-1 flex-col gap-6">
      <SettingsLine
        action={rules.isSuccess && rules.data.data.length > 0 ? newRule : null}
      >
        {RULES_LINE}
      </SettingsLine>
      <LearnedPaths orgId={orgId} />
      {body()}
      {editing ? (
        <RuleDialog
          key={editing.key}
          rule={editing.rule}
          open
          onOpenChange={(next) => {
            if (!next) setEditing(null);
          }}
          onSave={(rule, body) => setChange({ kind: "save", rule, body })}
        />
      ) : null}
      <ConfirmRuleChange
        change={change}
        vaultNames={vaultNames}
        onClose={() => setChange(null)}
      />
    </div>
  );
};
