import { NextResponse } from "next/server";
import { type CronHeartbeatStatus, signalCronHeartbeat } from "@/lib/cron-heartbeat";
import { cleanupAbandonedStagingMedia } from "@/lib/media-cleanup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The cleanup stops scanning after 40 s (STAGING_TIME_BUDGET_MS). The remaining
// 20 s covers the last delete batch plus the heartbeat ping (up to 5 s) that
// every 200/500 path awaits before responding.
export const maxDuration = 60;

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
    const result = await cleanupAbandonedStagingMedia();
    const event = { event: "media.staging_cleanup", ...result };

    if (result.failed > 0) {
      console.error(JSON.stringify(event));
      await heartbeat("failure", "MEDIA_STAGING_CLEANUP_INCOMPLETE");
      return NextResponse.json(
        {
          data: result,
          error: { code: "MEDIA_STAGING_CLEANUP_INCOMPLETE" },
        },
        { status: 500 },
      );
    }

    console.log(JSON.stringify(event));
    await heartbeat("success", "MEDIA_STAGING_CLEANUP_CLEAN");
    return NextResponse.json({ data: result, error: null });
  } catch {
    console.error(
      JSON.stringify({ event: "media.staging_cleanup_failed" }),
    );
    await heartbeat("failure", "MEDIA_STAGING_CLEANUP_FAILED");
    return NextResponse.json(
      { error: { code: "MEDIA_STAGING_CLEANUP_FAILED" } },
      { status: 500 },
    );
  }
}

function heartbeat(status: CronHeartbeatStatus, detail: string) {
  return signalCronHeartbeat({
    name: "media_cleanup",
    envVar: "MEDIA_CLEANUP_CRON_HEARTBEAT_URL",
    status,
    detail,
  });
}
