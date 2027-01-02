import { describe, expect, it } from "vitest";

import { failureMeaning } from "@/lib/assistant/answers";

describe("what a failed Apply or Undo means", () => {
  it.each([
    ["lost", 200, "DATABASE_OPERATION_FAILED"],
    ["lost", 0, "NETWORK_ERROR"],
    ["lost", 503, "ASSISTANT_UNCONFIRMED"],
    // None of these looked at the change, so they never prove that it was not applied.
    ["unheard", 401, "SESSION_EXPIRED"],
    ["unheard", 403, "CONTENT_MUTATION_FORBIDDEN"],
    ["unheard", 404, "SIGNUPS_ASSISTANT_DISABLED"],
    ["unheard", 429, "DATABASE_OPERATION_FAILED"],
    ["unheard", 409, "ASSISTANT_OUTCOME_UNPROVEN"],
    ["unheard", 409, "IDEMPOTENCY_CONFLICT"],
    ["unheard", 400, "DATABASE_OPERATION_FAILED"],
    ["refused", 409, "ASSISTANT_CONFLICT"],
    ["refused", 409, "ASSISTANT_UNDO_CONFLICT"],
    ["refused", 409, "FORM_SLUG_TAKEN"],
    ["refused", 422, "FORM_MISSING_PAYMENT_METHOD"],
  ] as const)("%s: %i %s", (meaning, status, code) => {
    expect(failureMeaning({ status, code })).toBe(meaning);
  });
});
