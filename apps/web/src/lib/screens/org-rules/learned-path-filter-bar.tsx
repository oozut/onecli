"use client";

import { useId, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@onecli/ui/components/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@onecli/ui/components/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@onecli/ui/components/popover";
import { cn } from "@onecli/ui/lib/utils";
import {
  matchingLearnedDomains,
  matchingLearnedServices,
  type LearnedPathFilter,
  type LearnedPathService,
} from "./learned-path-filter";

const ALL_DOMAINS = "__all-domains__";
const ALL_SERVICES = "__all-services__";

const serviceLabel = (
  services: readonly LearnedPathService[],
  key: string | null,
): string | null => {
  if (key === null) return null;
  const match = services.find((service) => service.key === key);
  return match?.name ?? key;
};

/** The two choices the field stands for, as one line. */
export const learnedPathFilterLabel = (
  filter: LearnedPathFilter,
  services: readonly LearnedPathService[],
): string => {
  const domain = filter.domain ?? "All domains";
  const service = serviceLabel(services, filter.service) ?? "All keys and apps";
  return `${domain} · ${service}`;
};

/**
 * One filter bar for the learned paths: domains first, then the keys and
 * apps under the names people gave them. Typing narrows both groups; a
 * domain and a key or app can both be set, and either can be cleared back
 * to everything from the same list.
 */
export const LearnedPathFilterBar = ({
  domains,
  services,
  filter,
  onChange,
}: {
  domains: readonly string[];
  services: readonly LearnedPathService[];
  filter: LearnedPathFilter;
  onChange: (filter: LearnedPathFilter) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const listId = useId();

  const shownDomains = matchingLearnedDomains(domains, query);
  const shownServices = matchingLearnedServices(services, query);
  const searching = query.trim() !== "";
  const nothing = shownDomains.length === 0 && shownServices.length === 0;
  const shown = learnedPathFilterLabel(filter, services);

  const chooseDomain = (domain: string | null) => {
    setQuery("");
    setOpen(false);
    onChange({ ...filter, domain });
  };
  const chooseService = (service: string | null) => {
    setQuery("");
    setOpen(false);
    onChange({ ...filter, service });
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-label="Filter learned paths"
          title={shown}
          className="h-8 min-w-64 max-w-full justify-between gap-2 px-2.5 font-normal"
        >
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-left text-xs",
              filter.domain === null &&
                filter.service === null &&
                "text-muted-foreground",
            )}
          >
            {shown}
          </span>
          <ChevronsUpDown
            aria-hidden="true"
            className="text-muted-foreground size-4 shrink-0"
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start">
        <Command shouldFilter={false} label="Find a domain or key">
          <CommandInput
            placeholder="Type a domain or key name"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={query}
            onValueChange={setQuery}
          />
          <CommandList id={listId}>
            {nothing ? (
              <p
                role="status"
                className="text-muted-foreground py-4 text-center text-sm"
              >
                No domain or key matches.
              </p>
            ) : null}
            {shownDomains.length > 0 ? (
              <CommandGroup heading="Domains">
                {searching ? null : (
                  <CommandItem
                    value={ALL_DOMAINS}
                    onSelect={() => chooseDomain(null)}
                  >
                    <span className="min-w-0 flex-1 truncate">All domains</span>
                    <Check
                      aria-hidden="true"
                      className={cn(
                        "size-4",
                        filter.domain === null ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </CommandItem>
                )}
                {shownDomains.map((host) => (
                  <CommandItem
                    key={host}
                    value={`domain:${host}`}
                    onSelect={() => chooseDomain(host)}
                  >
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-xs"
                      title={host}
                    >
                      {host}
                    </span>
                    <Check
                      aria-hidden="true"
                      className={cn(
                        "size-4",
                        filter.domain === host ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {shownServices.length > 0 ? (
              <CommandGroup heading="Keys and apps">
                {searching ? null : (
                  <CommandItem
                    value={ALL_SERVICES}
                    onSelect={() => chooseService(null)}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      All keys and apps
                    </span>
                    <Check
                      aria-hidden="true"
                      className={cn(
                        "size-4",
                        filter.service === null ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </CommandItem>
                )}
                {shownServices.map((service) => (
                  <CommandItem
                    key={service.key}
                    value={`service:${service.key}`}
                    onSelect={() => chooseService(service.key)}
                  >
                    <span
                      className="min-w-0 flex-1 truncate"
                      title={service.name}
                    >
                      {service.name}
                    </span>
                    <Check
                      aria-hidden="true"
                      className={cn(
                        "size-4",
                        filter.service === service.key
                          ? "opacity-100"
                          : "opacity-0",
                      )}
                    />
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};
