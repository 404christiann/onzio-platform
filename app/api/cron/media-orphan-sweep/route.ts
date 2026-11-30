import { NextResponse } from "next/server";
import { type CronHeartbeatStatus, signalCronHeartbeat } from "@/lib/cron-heartbeat";
import { runMediaOrphanSweep } from "@/lib/media-orphan-sweep";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The scan is one database call; enforce adds at most 50 copy/retire/remove rounds
// and a bounded trash purge.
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
    const result = await runMediaOrphanSweep();
    if (result.failed > 0) {
      console.error(JSON.stringify({ event: "media.orphan_sweep_incomplete", ...result }));
      await heartbeat("failure", "MEDIA_ORPHAN_SWEEP_INCOMPLETE");
      return NextResponse.json(
        { data: result, error: { code: "MEDIA_ORPHAN_SWEEP_INCOMPLETE" } },
        { status: 500 },
      );
    }
    await heartbeat("success", "MEDIA_ORPHAN_SWEEP_CLEAN");
    return NextResponse.json({ data: result, error: null });
  } catch {
    console.error(JSON.stringify({ event: "media.orphan_sweep_failed" }));
    await heartbeat("failure", "MEDIA_ORPHAN_SWEEP_FAILED");
    return NextResponse.json(
      { error: { code: "MEDIA_ORPHAN_SWEEP_FAILED" } },
      { status: 500 },
    );
  }
}

function heartbeat(status: CronHeartbeatStatus, detail: string) {
  return signalCronHeartbeat({
    name: "media_orphan_sweep",
    envVar: "MEDIA_ORPHAN_SWEEP_CRON_HEARTBEAT_URL",
    status,
    detail,
  });
}
