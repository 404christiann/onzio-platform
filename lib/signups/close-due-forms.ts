import { createServiceRoleClient } from "@/lib/supabase-service-role";

// The daily cron (/api/cron/signup-forms-close) calls closeDueForms, which calls onzio.close_due_forms as the
// service role. It closes nothing for families: onzio.submit_signup already refuses from closes_at on. It only
// brings the stored status of forms past their close date up to date. A second run finds nothing to do.

export type CloseDueFormsResult = {
  closed: number;
  /** Clubs with a form closed by this run, whose cached public pages are now out of date. */
  clubIds: string[];
};

type Service = ReturnType<typeof createServiceRoleClient>;

export async function closeDueForms(deps: { service?: Service } = {}): Promise<CloseDueFormsResult> {
  const service = deps.service ?? createServiceRoleClient();
  const { data, error } = await service.schema("onzio").rpc("close_due_forms");
  const row = (data ?? {}) as { closed?: unknown; club_ids?: unknown };
  if (
    error ||
    typeof row.closed !== "number" ||
    !Array.isArray(row.club_ids) ||
    !row.club_ids.every((id): id is string => typeof id === "string")
  ) {
    throw new Error(`Unable to close due sign-up forms: ${error?.message ?? "invalid result"}`);
  }
  return { closed: row.closed, clubIds: row.club_ids };
}
