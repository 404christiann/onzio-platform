import { createServiceRoleClient } from "@/lib/supabase-service-role";

// What the assistant's AI may spend (20270104120000_signups_assistant_spend.sql). Both functions are for the server
// only, so staff cannot lower their own count: call them only after requireSignupsAdminAuthorization, with the club and
// person it found. Amounts are millionths of a US dollar.

/** A month, in UTC. Chosen by Christian on January 2, 2027. */
export const SPEND_LIMITS = { club: 10_000_000, total: 50_000_000 } as const;

export type SpendStart =
  /** half: this call took the club, or all clubs together, past half of the month's limit. */
  | { status: "started"; callId: string; half: "club" | "total" | null }
  | { status: "in_progress" | "club_limit" | "total_limit" };

/** Takes the most a message can cost before the AI is asked. Throws when the count can't be read: then it is not asked. */
export async function beginAiCall(input: {
  clubId: string;
  messageId: string;
  userId: string;
  most: number;
  /** An unfinished call older than this was lost with its server. */
  giveUpAfterSeconds: number;
}): Promise<SpendStart> {
  const { data, error } = await createServiceRoleClient().schema("onzio").rpc("begin_assistant_ai_call", {
    p_club_id: input.clubId,
    p_message_id: input.messageId,
    p_actor_id: input.userId,
    p_most_microusd: input.most,
    p_club_limit_microusd: SPEND_LIMITS.club,
    p_total_limit_microusd: SPEND_LIMITS.total,
    p_give_up_after: `${input.giveUpAfterSeconds} seconds`,
  });
  const row = data as { status?: unknown; call_id?: unknown; half?: unknown } | null;
  if (!error && row?.status === "started" && typeof row.call_id === "string") {
    return { status: "started", callId: row.call_id, half: row.half === "club" || row.half === "total" ? row.half : null };
  }
  if (!error && (row?.status === "in_progress" || row?.status === "club_limit" || row?.status === "total_limit")) return { status: row.status };
  throw new Error("The assistant's spending could not be read");
}

/** Replaces the highest cost with the real one. Null when nobody knows it: the highest cost then stays. */
export async function settleAiCall(clubId: string, callId: string, cost: number | null): Promise<void> {
  const { error } = await createServiceRoleClient().schema("onzio").rpc("settle_assistant_ai_call", {
    p_club_id: clubId,
    p_call_id: callId,
    p_cost_microusd: cost,
  });
  // The count is then too high, never too low.
  if (error) console.error(JSON.stringify({ event: "signups_assistant.settle_failed" }));
}
