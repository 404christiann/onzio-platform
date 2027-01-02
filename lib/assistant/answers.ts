// What a failed Apply or Undo says about the change itself. For the browser.

const NO_VERDICT = new Set(["ASSISTANT_OUTCOME_UNPROVEN", "IDEMPOTENCY_CONFLICT", "DATABASE_OPERATION_FAILED"]);

/**
 * - lost: no answer, one that broke off on the way (a good status without its content), or the server could not tell. The change may have gone through.
 * - unheard: turned away before the change was looked at, such as by an expired session. It says nothing about an
 *   earlier try, so a change that was unconfirmed before still is.
 * - refused: a rule said no to this change, so it did not go through.
 */
export function failureMeaning({ status, code }: { status: number; code: string }): "lost" | "unheard" | "refused" {
  if (status < 400 || status >= 500) return "lost";
  return (status === 400 || status === 409 || status === 422) && !NO_VERDICT.has(code) ? "refused" : "unheard";
}
