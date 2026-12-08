import { NextResponse } from "next/server";
import { runBillingDriftAlert } from "@/lib/billing-drift";
import {
  runBillingLifecycle,
  signalLifecycleHeartbeat,
} from "@/lib/billing-lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function unauthorized() {
  return NextResponse.json(
    { error: { code: "CRON_AUTHENTICATION_REQUIRED" } },
    { status: 401 },
  );
}

// cron-heartbeat sets no limit, but keep the monitor's ping body small; the full list is in the log.
const MAX_HEARTBEAT_DETAIL_LENGTH = 2000;

const UNRESOLVED_FIXES = ["extend_club_grace", "operator_hold", "archive_club"];

function lifecycleAlertHeartbeatDetail(
  clubs: readonly { clubId: string; reason: string }[],
  unresolved: boolean,
  divergent: boolean,
): string {
  const parts = clubs.map(({ clubId, reason }) => `LIFECYCLE_ALERT:${clubId}:${reason}`);
  if (parts.length === 0) parts.push("LIFECYCLE_ALERT");
  const tail =
    (unresolved ? `;FIX:${UNRESOLVED_FIXES.join("|")}` : "") +
    (divergent ? ";RECONCILIATION_DIVERGENCE" : "");
  // Reserve room for the tails and a ";+N more" marker so neither is ever cut off.
  const budget = MAX_HEARTBEAT_DETAIL_LENGTH - tail.length - 16;
  let detail = parts[0].slice(0, budget);
  let kept = 1;
  while (kept < parts.length && detail.length + 1 + parts[kept].length <= budget) {
    detail = `${detail};${parts[kept]}`;
    kept += 1;
  }
  if (kept < parts.length) detail = `${detail};+${parts.length - kept} more`;
  return `${detail}${tail}`;
}

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (
    !cronSecret ||
    request.headers.get("authorization") !== `Bearer ${cronSecret}`
  ) {
    return unauthorized();
  }

  try {
    // Inside the try so a crash here pings `/fail` instead of going silent. The drift alert
    // never throws in practice and must not change the response, so it runs first and alone.
    await runBillingDriftAlert();
    const result = await runBillingLifecycle();
    const event = { event: "billing.lifecycle", ...result };
    if (
      typeof result.eligible !== "number" ||
      !Array.isArray(result.overdue)
    ) {
      // Fail closed: a missing field is the same class of bug as this morning's
      // "success" ping when the run could not actually tell.
      console.error(JSON.stringify({ event: "billing.lifecycle_result_shape_mismatch" }));
      await signalLifecycleHeartbeat("failure", "LIFECYCLE_RESULT_SHAPE_MISMATCH");
      return NextResponse.json(
        { error: { code: "LIFECYCLE_RESULT_SHAPE_MISMATCH" } },
        { status: 500 },
      );
    }
    const overdue = result.overdue;
    if (overdue.length > 0) {
      // An alert means a club is 'unresolved' (lapsed, no deadline; reported every run until an
      // operator resolves it) or its cache did not converge to the decider ('not_converged').
      // A healthy ping means neither.
      const clubs = overdue.map(({ clubId, reason }) => ({ clubId, reason }));
      const unresolved = clubs.some(({ reason }) => reason === "unresolved");
      const notConverged = clubs.some(({ reason }) => reason === "not_converged");
      const fixes = unresolved ? UNRESOLVED_FIXES : undefined;
      console.error(
        JSON.stringify({ ...event, event: "billing.lifecycle_alert", clubs, fixes }),
      );
      await signalLifecycleHeartbeat(
        "failure",
        lifecycleAlertHeartbeatDetail(clubs, unresolved, result.divergences > 0),
      );
      return NextResponse.json(
        {
          data: result,
          error: {
            // A failed cache write is never hidden behind 'unresolved'.
            code: unresolved && !notConverged ? "LIFECYCLE_UNRESOLVED" : "LIFECYCLE_NOT_CONVERGED",
            clubs,
            ...(fixes ? { fixes } : {}),
          },
        },
        { status: 500 },
      );
    }
    if (result.divergences > 0) {
      console.error(JSON.stringify(event));
      await signalLifecycleHeartbeat("failure", "RECONCILIATION_DIVERGENCE");
      return NextResponse.json(
        { data: result, error: { code: "RECONCILIATION_DIVERGENCE" } },
        { status: 500 },
      );
    }

    await signalLifecycleHeartbeat("success", "BILLING_LIFECYCLE_CLEAN");
    console.log(JSON.stringify(event));
    return NextResponse.json({ data: result, error: null });
  } catch (error) {
    const shapeMismatch =
      error instanceof Error && error.message === "LIFECYCLE_RESULT_SHAPE_MISMATCH";
    const code = shapeMismatch ? "LIFECYCLE_RESULT_SHAPE_MISMATCH" : "BILLING_LIFECYCLE_FAILED";
    console.error(
      JSON.stringify({
        event: shapeMismatch
          ? "billing.lifecycle_result_shape_mismatch"
          : "billing.lifecycle_failed",
      }),
    );
    await signalLifecycleHeartbeat("failure", code);
    return NextResponse.json({ error: { code } }, { status: 500 });
  }
}
