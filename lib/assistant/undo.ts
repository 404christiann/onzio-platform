import type { FormVersionState } from "@/lib/signups/forms-service";

// The server's clock can be a little ahead of the database's, which decides. Inside this margin Undo still asks.
const CLOCK_SKEW_MS = 60_000;

const sameMoment = (a: string | null, b: string | null) => (a === null || b === null ? a === b : Date.parse(a) === Date.parse(b));

/**
 * Whether putting `restored` back could let families sign up when the form as it is now would not, at once or
 * later: that version is open, and its status or dates differ from now. Christian's rule asks for an explicit
 * confirm then. A linked program that is closed today makes no difference, because it can open again. A version
 * whose own close date has passed comes back closed, so it never needs one.
 */
export function undoCouldReopen(restored: FormVersionState, current: FormVersionState, now: Date = new Date()): boolean {
  if (restored.status !== "open" || restored.archived) return false;
  if (restored.closesAt !== null && Date.parse(restored.closesAt) <= now.getTime() - CLOCK_SKEW_MS) return false;
  return restored.status !== current.status
    || restored.archived !== current.archived
    || !sameMoment(restored.opensAt, current.opensAt)
    || !sameMoment(restored.closesAt, current.closesAt);
}
