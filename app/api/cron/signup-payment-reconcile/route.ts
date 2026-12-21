import { NextResponse } from "next/server";
import { type CronHeartbeatStatus, signalCronHeartbeat } from "@/lib/cron-heartbeat";
import { reconcileSignupPaymentAttempts } from "@/lib/signups/stripe-reconcile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function unauthorized() {
  return NextResponse.json(
    { error: { code: "CRON_AUTHENTICATION_REQUIRED" } },
    { status: 401 },
  );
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
    const result = await reconcileSignupPaymentAttempts();
    const event = { event: "signup_payment_reconcile.sweep", ...result };
    if (result.failed > 0) {
      console.error(JSON.stringify(event));
      await heartbeat("failure", "SIGNUP_PAYMENT_RECONCILE_INCOMPLETE");
      return NextResponse.json(
        {
          data: result,
          error: { code: "SIGNUP_PAYMENT_RECONCILE_INCOMPLETE" },
        },
        { status: 500 },
      );
    }
    console.log(JSON.stringify(event));
    await heartbeat("success", "SIGNUP_PAYMENT_RECONCILE_CLEAN");
    return NextResponse.json({ data: result, error: null });
  } catch {
    console.error(JSON.stringify({ event: "signup_payment_reconcile.sweep_failed" }));
    await heartbeat("failure", "SIGNUP_PAYMENT_RECONCILE_FAILED");
    return NextResponse.json(
      { error: { code: "SIGNUP_PAYMENT_RECONCILE_FAILED" } },
      { status: 500 },
    );
  }
}

function heartbeat(status: CronHeartbeatStatus, detail: string) {
  return signalCronHeartbeat({
    name: "signup_payment_reconcile",
    envVar: "SIGNUP_PAYMENT_RECONCILE_CRON_HEARTBEAT_URL",
    status,
    detail,
  });
}
