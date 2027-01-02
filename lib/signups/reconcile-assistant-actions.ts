import { createServiceRoleClient } from "@/lib/supabase-service-role";

// The daily cron (/api/cron/signup-forms-close) calls this after closing due forms. It adds the Onzio assistant's
// log events that are missing because the server stopped between a form write and its log, each proven by that
// write's own receipt. It never touches a form. A second run finds nothing to do.

export type ReconcileAssistantResult = {
  repaired: number;
  /** Clubs with an event added. Their public pages may not have been refreshed after the form write either. */
  clubIds: string[];
};

type Service = ReturnType<typeof createServiceRoleClient>;

export async function reconcileAssistantActions(deps: { service?: Service } = {}): Promise<ReconcileAssistantResult> {
  const service = deps.service ?? createServiceRoleClient();
  const { data, error } = await service.schema("onzio").rpc("reconcile_assistant_actions");
  const row = (data ?? {}) as { repaired?: unknown; club_ids?: unknown };
  if (
    error ||
    typeof row.repaired !== "number" ||
    !Array.isArray(row.club_ids) ||
    !row.club_ids.every((id): id is string => typeof id === "string")
  ) {
    throw new Error(`Unable to reconcile assistant actions: ${error?.message ?? "invalid result"}`);
  }
  return { repaired: row.repaired, clubIds: row.club_ids };
}
