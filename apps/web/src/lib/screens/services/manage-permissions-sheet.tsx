"use client";

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@onecli/ui/components/sheet";
import type { Service } from "@/lib/api/v2-services";
import { ServicePermissions } from "./service-permissions";
import { ServiceRules } from "./service-rules";
import { permissionsNote } from "./service-permissions-editor";

export interface ManagePermissionsSheetProps {
  /** The organization, for the rules the service's pages manage. */
  orgId: string;
  /** The service whose permissions are managed. Null: the sheet is closed. */
  service: Pick<Service, "id" | "kind" | "name"> | null;
  /** The service's vault, for the note. Null while it is not known. */
  vaultName: string | null;
  onClose: () => void;
  /** Where the keyboard goes once the sheet is closed: the Manage button. */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * "What agents may do" with one service, from a list: a sheet at the right
 * with the same controls the service page has. An app's tools in their groups,
 * or a key's one level. Nothing is sent until Save.
 */
export const ManagePermissionsSheet = ({
  orgId,
  service,
  vaultName,
  onClose,
  onCloseAutoFocus,
}: ManagePermissionsSheetProps) => (
  <Sheet
    open={service !== null}
    onOpenChange={(open) => {
      if (!open) onClose();
    }}
  >
    <SheetContent
      side="right"
      className="w-full gap-0 sm:max-w-[560px]"
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <SheetHeader className="border-b">
        <SheetTitle className="truncate pr-6">
          Manage permissions · {service?.name}
        </SheetTitle>
        <SheetDescription>{permissionsNote(vaultName)}</SheetDescription>
      </SheetHeader>
      {service ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <ServicePermissions
            key={service.id}
            service={service}
            vaultName={vaultName}
            layout="sheet"
            onCancel={onClose}
          />
          <ServiceRules
            embedded
            orgId={orgId}
            serviceId={service.id}
            serviceName={service.name}
          />
        </div>
      ) : null}
    </SheetContent>
  </Sheet>
);
