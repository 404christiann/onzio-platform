import { failContract } from "@/lib/contract-error";
import { signalCronHeartbeat } from "@/lib/cron-heartbeat";
import { revalidateClub } from "@/lib/revalidate-club";
import { createServiceRoleClient } from "@/lib/supabase-service-role";

export type BillingLifecycleRecord = {
  clubId: string;
  kind: "customer" | "demo" | "test";
  publicAccess: "preview" | "live" | "grace" | "suspended";
  intendedPriceId: string | null;
  actualPriceId: string | null;
  status: string | null;
  paidThrough: string | null;
  graceEndsAt: string | null;
  recordedOperations?: readonly string[];
};

type LifecycleOptions = {
  now: Date;
  suspensionEnabled: boolean;
  reconciliationEnabled: boolean;
};

type Warning = { clubId: string; day: 7 | 17; operation: string };
type Suspension = { clubId: string; operation: "billing_suspended" };
type Divergence = {
  clubId: string;
  reason: "PRICE_MISMATCH" | "BILLING_INTENT_MISSING" | "SUBSCRIPTION_MISSING";
  operation: "billing_reconciliation_divergence";
};

function time(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function planBillingLifecycle(
  records: readonly BillingLifecycleRecord[],
  options: LifecycleOptions,
): {
  warnings: Warning[];
  suspensions: Suspension[];
  divergences: Divergence[];
} {
  if (!(options.now instanceof Date) || !Number.isFinite(options.now.getTime())) {
    failContract("INVALID_LIFECYCLE_TIME");
  }

  const warnings: Warning[] = [];
  const suspensions: Suspension[] = [];
  const divergences: Divergence[] = [];
  const now = options.now.getTime();

  for (const record of records) {
    if (record.kind !== "customer") continue;
    const recorded = new Set(record.recordedOperations ?? []);
    const paidThrough = time(record.paidThrough);
    const graceEndsAt = time(record.graceEndsAt);

    if (record.status === "past_due" && paidThrough !== null) {
      for (const threshold of [
        { day: 7 as const, operation: "billing_grace_warning_day_7" },
        { day: 17 as const, operation: "billing_grace_warning_day_17" },
      ]) {
        const thresholdAt = paidThrough + threshold.day * 86_400_000;
        if (now >= thresholdAt && !recorded.has(threshold.operation)) {
          warnings.push({
            clubId: record.clubId,
            day: threshold.day,
            operation: threshold.operation,
          });
        }
      }
    }

    if (
      options.suspensionEnabled &&
      graceEndsAt !== null &&
      now > graceEndsAt &&
      record.publicAccess !== "suspended"
    ) {
      suspensions.push({
        clubId: record.clubId,
        operation: "billing_suspended",
      });
    }

    if (options.reconciliationEnabled) {
      let reason: Divergence["reason"] | null = null;
      if (!record.intendedPriceId) reason = "BILLING_INTENT_MISSING";
      else if (!record.actualPriceId) reason = "SUBSCRIPTION_MISSING";
      else if (record.intendedPriceId !== record.actualPriceId) {
        reason = "PRICE_MISMATCH";
      }
      if (reason) {
        divergences.push({
          clubId: record.clubId,
          reason,
          operation: "billing_reconciliation_divergence",
        });
      }
    }
  }

  return { warnings, suspensions, divergences };
}

function requiredFlag(name: string): boolean {
  const value = process.env[name];
  if (value === "true") return true;
  if (value === "false") return false;
  failContract("LIFECYCLE_CONFIGURATION_INVALID", `${name} must be true or false.`);
}

/**
 * A customer club the lifecycle run cannot leave alone. Reason "unresolved": the decider reports a
 * lapsed club with no deadline; reported on every run until an operator resolves it
 * (extend_club_grace, operator hold, or archive). Reason "not_converged": the stored public_access
 * still disagrees with the decider after the run's write. A converged clock/hold club never alerts.
 */
export type OverdueClub = { clubId: string; reason: string };

/**
 * Counts from one lifecycle run. `eligible` and `overdue` are required: a result missing either
 * is a shape mismatch, not a clean run.
 */
export type BillingLifecycleResult = {
  warnings: number;
  suspensions: number;
  divergences: number;
  eligible: number;
  overdue: OverdueClub[];
};

const MAX_OVERDUE_REASON_LENGTH = 100;

function parseOverdue(value: unknown): OverdueClub[] {
  if (!Array.isArray(value)) throw new Error("BILLING_LIFECYCLE_RESULT_INVALID");
  return value.map((entry) => {
    const item = entry as Record<string, unknown> | null;
    const clubId = item?.club_id;
    const reason = item?.reason;
    if (
      typeof clubId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clubId) ||
      typeof reason !== "string" ||
      reason.length === 0 ||
      reason.length > MAX_OVERDUE_REASON_LENGTH
    ) {
      throw new Error("BILLING_LIFECYCLE_RESULT_INVALID");
    }
    return { clubId, reason };
  });
}

/** Validates the RPC's jsonb result. Throws `BILLING_LIFECYCLE_RESULT_INVALID` on any bad field. */
export function parseBillingLifecycleResult(data: unknown): BillingLifecycleResult {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("BILLING_LIFECYCLE_RESULT_INVALID");
  }
  const result = data as Record<string, unknown>;
  const counts = (keys: readonly string[]): number[] =>
    keys.map((key) => {
      const value = result[key];
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
        throw new Error("BILLING_LIFECYCLE_RESULT_INVALID");
      }
      return value;
    });
  const [warnings, suspensions, divergences] = counts(["warnings", "suspensions", "divergences"]);
  // Missing overdue fields are a different failure from a malformed value: the caller cannot
  // tell whether anything past grace is still public.
  const overdueKeys = ["eligible", "overdue"];
  if (overdueKeys.some((key) => !(key in result))) {
    throw new Error("LIFECYCLE_RESULT_SHAPE_MISMATCH");
  }
  const [eligible] = counts(["eligible"]);
  return {
    warnings,
    suspensions,
    divergences,
    eligible,
    overdue: parseOverdue(result.overdue),
  };
}

export async function runBillingLifecycle(now = new Date()): Promise<BillingLifecycleResult> {
  if (!Number.isFinite(now.getTime())) failContract("INVALID_LIFECYCLE_TIME");
  // Wall-clock start (not p_now, which a caller may backdate); audit rows are stamped by the database.
  const startedAt = new Date(Date.now() - 60_000);
  const { data, error } = await createServiceRoleClient()
    .schema("onzio")
    .rpc("run_billing_lifecycle", {
      p_now: now.toISOString(),
      // Ignored by the SQL (a dead parameter: the run always converges). Still passed and still
      // validated so the RPC signature and env contract stay unchanged until the switch is retired.
      p_suspension_enabled: requiredFlag("LIFECYCLE_SUSPENSION_ENABLED"),
      p_reconciliation_enabled: requiredFlag("LIFECYCLE_RECONCILIATION_ENABLED"),
    });
  if (error || !data || typeof data !== "object") {
    throw new Error("BILLING_LIFECYCLE_FAILED");
  }
  const result = parseBillingLifecycleResult(data);
  // `reopened` is informational, not part of the result contract; it is read raw only to decide
  // whether reopened clubs need revalidating too.
  const reopened = (data as Record<string, unknown>).reopened;
  if (result.suspensions > 0) await revalidateClubsFromAudit("billing_suspended", startedAt);
  if (typeof reopened === "number" && reopened > 0) {
    await revalidateClubsFromAudit("billing_access_cache_reopened", startedAt);
  }
  return result;
}

// The RPC only returns counts, so find the clubs it just suspended or reopened from their audit
// rows. Best effort: a failed lookup must not fail a run that committed (the 300s cache expiry is
// the backstop).
async function revalidateClubsFromAudit(
  operation: "billing_suspended" | "billing_access_cache_reopened",
  since: Date,
): Promise<void> {
  try {
    const { data, error } = await createServiceRoleClient()
      .schema("onzio")
      .from("audit_events")
      .select("club_id")
      .eq("operation", operation)
      .gte("created_at", since.toISOString());
    if (error) throw error;
    const clubIds = new Set<string>();
    for (const row of data ?? []) if (typeof row.club_id === "string") clubIds.add(row.club_id);
    for (const clubId of clubIds) revalidateClub(clubId);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "billing.lifecycle_revalidate_failed",
        error: error instanceof Error ? error.name : "unknown",
      }),
    );
  }
}

/**
 * Pings the lifecycle monitor (`LIFECYCLE_CRON_HEARTBEAT_URL`) via the shared cron heartbeat.
 * Never throws: a slow or failing monitor must not turn a lifecycle run
 * that worked into a failed one. Logs `billing.lifecycle_heartbeat_failed` with the status
 * or an error code, never the URL.
 */
export async function signalLifecycleHeartbeat(
  status: "success" | "failure",
  detail: string,
): Promise<void> {
  await signalCronHeartbeat({
    name: "lifecycle",
    envVar: "LIFECYCLE_CRON_HEARTBEAT_URL",
    status,
    detail,
    failureEvent: "billing.lifecycle_heartbeat_failed",
  });
}
