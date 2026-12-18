"use client";

import { useRef, useState } from "react";
import { FileJson, Upload } from "lucide-react";
import { Badge } from "@onecli/ui/components/badge";
import { Button } from "@onecli/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@onecli/ui/components/dialog";
import type {
  ServiceRuleBookDocument,
  ServiceRuleImportAnswer,
  ServiceRuleImportOutcome,
} from "@/lib/api/v2-service-rules";
import { useImportServiceRules } from "@/hooks/use-service-rules";
import { RequestIdLine } from "@/lib/components/request-id-line";
import { requestIdOf } from "@/lib/screens/refusals";

/** The words of one outcome, in the preview and after the apply. */
const outcomeWords = (
  outcome: ServiceRuleImportOutcome["outcome"],
  applied: boolean,
): string => {
  switch (outcome) {
    case "create":
      return applied ? "Created" : "Will create";
    case "exists":
      return "Already there";
    case "invalid":
      return "Refused";
  }
};

const outcomeBadge = (
  outcome: ServiceRuleImportOutcome["outcome"],
): "allow" | "ask" | "never" => {
  switch (outcome) {
    case "create":
      return "allow";
    case "exists":
      return "ask";
    case "invalid":
      return "never";
  }
};

const summary = (answer: ServiceRuleImportAnswer): string =>
  [
    `${answer.created} to ${answer.dryRun ? "create" : "created"}`,
    `${answer.skipped} already there`,
    `${answer.invalid} refused`,
  ].join(" · ");

/**
 * Import a service's rule book: the file is previewed first (the API's dry
 * run), and only the Apply button writes. Every refusal carries its reason,
 * so a target outside the service's hosts is read, not guessed.
 */
export const ImportServiceRulesDialog = ({
  serviceId,
  serviceName,
  open,
  onOpenChange,
}: {
  serviceId: string;
  serviceName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const input = useRef<HTMLInputElement>(null);
  const importBook = useImportServiceRules(serviceId);
  const [document, setDocument] = useState<ServiceRuleBookDocument | null>(
    null,
  );
  const [answer, setAnswer] = useState<ServiceRuleImportAnswer | null>(null);
  const [error, setError] = useState<{
    message: string;
    requestId: string | null;
  } | null>(null);

  const close = () => {
    setDocument(null);
    setAnswer(null);
    setError(null);
    onOpenChange(false);
  };

  const read = async (file: File) => {
    setError(null);
    setAnswer(null);
    setDocument(null);
    try {
      const parsed = JSON.parse(await file.text()) as ServiceRuleBookDocument;
      setDocument(parsed);
      setAnswer(
        await importBook.mutateAsync({ document: parsed, dryRun: true }),
      );
    } catch (failure) {
      setError({
        message:
          failure instanceof Error
            ? failure.message
            : "That file could not be read.",
        requestId: failure instanceof Error ? requestIdOf(failure) : null,
      });
    }
  };

  const apply = async () => {
    if (document === null) return;
    setError(null);
    try {
      setAnswer(await importBook.mutateAsync({ document, dryRun: false }));
    } catch (failure) {
      setError({
        message: failure instanceof Error ? failure.message : "Import failed.",
        requestId: failure instanceof Error ? requestIdOf(failure) : null,
      });
    }
  };

  const applied = answer !== null && !answer.dryRun;
  const refusals = answer?.entries.filter((one) => one.outcome === "invalid");

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Import rules for {serviceName}</DialogTitle>
          <DialogDescription>
            An OpenAPI 3.1 rule book made by Export (or a legacy v1 document),
            here or on another OneCLI. Every rule is added to this
            service&apos;s vault only. Nothing is written until you apply, and a
            rule that already exists is skipped.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <input
            ref={input}
            type="file"
            accept="application/json,.json"
            className="sr-only"
            aria-label="Service rule book"
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Cleared so choosing the same file again fires onChange.
              event.target.value = "";
              if (file) void read(file);
            }}
          />
          <Button
            variant="outline"
            onClick={() => input.current?.click()}
            disabled={importBook.isPending}
          >
            <FileJson aria-hidden="true" />
            Choose a file
          </Button>

          {error === null ? null : (
            <p className="text-destructive text-sm" role="alert">
              {error.message}
              <RequestIdLine requestId={error.requestId} />
            </p>
          )}

          {answer === null ? null : (
            <div className="flex flex-col gap-2">
              <p className="text-sm font-medium" aria-live="polite">
                {applied ? "Applied. " : "Preview. "}
                {summary(answer)}
              </p>
              {refusals && refusals.length > 0 ? (
                <ul className="flex flex-col gap-1">
                  {refusals.slice(0, 10).map((one) => (
                    <li
                      key={one.index}
                      className="flex items-start gap-2 text-xs"
                    >
                      <Badge variant={outcomeBadge(one.outcome)}>
                        {outcomeWords(one.outcome, applied)}
                      </Badge>
                      <span>{one.name}</span>
                      <span className="text-muted-foreground">
                        {one.reason}
                      </span>
                    </li>
                  ))}
                  {refusals.length > 10 ? (
                    <li className="text-muted-foreground text-xs">
                      … and {refusals.length - 10} more refused.
                    </li>
                  ) : null}
                </ul>
              ) : null}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {applied ? "Done" : "Cancel"}
          </Button>
          {applied || answer === null || answer.created === 0 ? null : (
            <Button
              onClick={() => void apply()}
              disabled={importBook.isPending}
            >
              <Upload aria-hidden="true" />
              Apply {answer.created} rule{answer.created === 1 ? "" : "s"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
