import { NextResponse } from "next/server";
import { type CronHeartbeatStatus, signalCronHeartbeat } from "@/lib/cron-heartbeat";
import { revalidateClub } from "@/lib/revalidate-club";
import { closeDueForms } from "@/lib/signups/close-due-forms";
import { reconcileAssistantActions } from "@/lib/signups/reconcile-assistant-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Marks sign-up forms past their close date as closed. Sign-ups stopped at that moment already: the database
// refuses them by the date itself, whether or not this has run. Then fills gaps in the Onzio assistant's log. Each
// part runs even when the other one fails.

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

  const [forms, assistant] = await Promise.allSettled([closeDueForms(), reconcileAssistantActions()]);
  const done = [forms, assistant].flatMap((part) => (part.status === "fulfilled" ? part.value.clubIds : []));
  let refreshed = true;
  for (const clubId of new Set(done)) {
    try {
      revalidateClub(clubId);
    } catch {
      refreshed = false;
    }
  }

  if (forms.status === "rejected" || assistant.status === "rejected" || !refreshed) {
    console.error(
      JSON.stringify({
        event: "signup_forms_close.failed",
        forms: forms.status === "fulfilled",
        assistant: assistant.status === "fulfilled",
        refreshed,
      }),
    );
    await heartbeat("failure", "SIGNUP_FORMS_CLOSE_FAILED");
    return NextResponse.json({ error: { code: "SIGNUP_FORMS_CLOSE_FAILED" } }, { status: 500 });
  }
  const result = {
    closed: forms.value.closed,
    clubs: forms.value.clubIds.length,
    assistantEventsRepaired: assistant.value.repaired,
  };
  console.log(JSON.stringify({ event: "signup_forms_close.run", ...result }));
  await heartbeat("success", "SIGNUP_FORMS_CLOSE_CLEAN");
  return NextResponse.json({ data: result, error: null });
}

function heartbeat(status: CronHeartbeatStatus, detail: string) {
  return signalCronHeartbeat({
    name: "signup_forms_close",
    envVar: "SIGNUP_FORMS_CLOSE_CRON_HEARTBEAT_URL",
    status,
    detail,
  });
}
