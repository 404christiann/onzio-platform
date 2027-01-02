import { AdminConfirmDialog } from "@/components/admin/ui/AdminConfirmDialog";
import { formatFormDate, timeZoneLabel } from "@/lib/signups/form-dates";

import type { AssistantUndo, Reopens } from "./useAssistantUndo";

function whatComesBack({ opensAt, closesAt, capacity }: Reopens, timeZone: string): string {
  const from = opensAt ? `from ${formatFormDate(opensAt, "open", timeZone)}` : "right away";
  const until = closesAt ? `, through ${formatFormDate(closesAt, "close", timeZone)}` : ", with no last day";
  const spots = capacity === null ? "no limit on spots" : `${capacity} ${capacity === 1 ? "spot" : "spots"}`;
  return `Families can sign up ${from}${until} (${timeZoneLabel(timeZone)}), with ${spots}.`;
}

/** Asked before an undo that could open a form to families again, now or later. */
export function UndoReopenDialog({ undo, timeZone }: { undo: AssistantUndo; timeZone: string }) {
  const asking = undo.state?.phase === "confirm" ? undo.state : null;
  return (
    <AdminConfirmDialog
      open={asking !== null}
      title="Let families sign up again?"
      confirmLabel="Yes, undo it"
      onCancel={undo.clear}
      onConfirm={() => asking && void undo.undo(asking.actionId, true)}
    >
      {asking && <>Undoing this can open the form to families. {whatComesBack(asking.reopens, timeZone)}</>}
    </AdminConfirmDialog>
  );
}
