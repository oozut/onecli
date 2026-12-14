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
  LearningDocument,
  LearningImportAnswer,
} from "@/lib/api/v2-learning";
import { useImportLearning } from "@/hooks/use-v2-learning";

const OUTCOME_BADGE = {
  create: "allow",
  exists: "ask",
  invalid: "never",
} as const;

const OUTCOME_LABEL = {
  create: "Will create",
  exists: "Already there",
  invalid: "Refused",
} as const;

const summary = (answer: LearningImportAnswer): string =>
  [
    `${answer.created} to ${answer.dryRun ? "create" : "created"}`,
    `${answer.skipped} already there`,
    `${answer.invalid} refused`,
  ].join(" · ");

/**
 * Import a learning document: the file is previewed first (the API's dry run),
 * and only the Apply button writes. Every refusal carries its reason, so a
 * refused vault slug or an impossible control is read, not guessed.
 */
export const ImportLearningDialog = ({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const input = useRef<HTMLInputElement>(null);
  const importDocument = useImportLearning();
  const [document, setDocument] = useState<LearningDocument | null>(null);
  const [answer, setAnswer] = useState<LearningImportAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);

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
      const parsed = JSON.parse(await file.text()) as LearningDocument;
      setDocument(parsed);
      setAnswer(
        await importDocument.mutateAsync({ document: parsed, dryRun: true }),
      );
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "That file could not be read.",
      );
    }
  };

  const apply = async () => {
    if (document === null) return;
    setError(null);
    try {
      setAnswer(await importDocument.mutateAsync({ document, dryRun: false }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Import failed.");
    }
  };

  const refusals = answer?.entries.filter((one) => one.outcome === "invalid");
  const applied = answer !== null && !answer.dryRun;

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Import learned paths</DialogTitle>
          <DialogDescription>
            A learning document made by Export, here or on another OneCLI.
            Nothing is written until you apply, and a rule that already exists
            is skipped.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <input
            ref={input}
            type="file"
            accept="application/json,.json"
            className="sr-only"
            aria-label="Learning document"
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
            disabled={importDocument.isPending}
          >
            <FileJson aria-hidden="true" />
            Choose a file
          </Button>

          {error === null ? null : (
            <p className="text-destructive text-sm" role="alert">
              {error}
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
                      key={`${one.index}-${one.host}${one.pathPattern}`}
                      className="flex items-start gap-2 text-xs"
                    >
                      <Badge variant={OUTCOME_BADGE[one.outcome]}>
                        {OUTCOME_LABEL[one.outcome]}
                      </Badge>
                      <span className="font-mono">
                        {one.host}
                        {one.pathPattern}
                      </span>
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
          {applied || answer === null ? null : (
            <Button
              onClick={() => void apply()}
              disabled={importDocument.isPending}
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
