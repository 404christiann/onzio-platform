import { NextResponse } from "next/server";
import { type CronHeartbeatStatus, signalCronHeartbeat } from "@/lib/cron-heartbeat";
import { revalidateClub } from "@/lib/revalidate-club";
import { closeDueForms } from "@/lib/signups/close-due-forms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Marks sign-up forms past their close date as closed. Sign-ups stopped at that moment already: the database
// refuses them by the date itself, whether or not this has run.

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
    const { closed, clubIds } = await closeDueForms();
    for (const clubId of clubIds) revalidateClub(clubId);
    const result = { closed, clubs: clubIds.length };
    console.log(JSON.stringify({ event: "signup_forms_close.run", ...result }));
    await heartbeat("success", "SIGNUP_FORMS_CLOSE_CLEAN");
    return NextResponse.json({ data: result, error: null });
  } catch {
    console.error(JSON.stringify({ event: "signup_forms_close.failed" }));
    await heartbeat("failure", "SIGNUP_FORMS_CLOSE_FAILED");
    return NextResponse.json(
      { error: { code: "SIGNUP_FORMS_CLOSE_FAILED" } },
      { status: 500 },
    );
  }
}

function heartbeat(status: CronHeartbeatStatus, detail: string) {
  return signalCronHeartbeat({
    name: "signup_forms_close",
    envVar: "SIGNUP_FORMS_CLOSE_CRON_HEARTBEAT_URL",
    status,
    detail,
  });
}
