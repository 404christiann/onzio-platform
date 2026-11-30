const HEARTBEAT_TIMEOUT_MS = 5000;

export type CronHeartbeatStatus = "success" | "failure";

export type CronHeartbeatInput = {
  /** Short cron name, e.g. "media_orphan_sweep". It names the default log event and config error code. */
  name: string;
  /** Env var holding the monitor's ping URL. Read on every call, never logged. */
  envVar: string;
  status: CronHeartbeatStatus;
  detail: string;
  /** Log event for a monitor problem. Defaults to `cron.<name>_heartbeat_failed`. */
  failureEvent?: string;
};

class HeartbeatConfigurationError extends Error {}

/**
 * Pings a Healthchecks-style monitor for one Vercel cron run: success goes to the URL, failure
 * goes to `<url>/fail`. Never throws: a slow, failing or unconfigured monitor must not change the
 * cron's HTTP status. Logs the failure event with the HTTP status or an error code, never the URL.
 * Only https URLs (or http on 127.0.0.1) are accepted.
 *
 * Stale runs are the monitor's job, not this code's. Every cron in vercel.json runs once a day, so
 * each check should use period = 1 day and grace = 1 day: a missed run alerts once the last ping is
 * older than 2x the interval. A 401 (no or wrong CRON_SECRET) must not ping, because nothing ran.
 */
export async function signalCronHeartbeat({
  name,
  envVar,
  status,
  detail,
  failureEvent = `cron.${name}_heartbeat_failed`,
}: CronHeartbeatInput): Promise<void> {
  const configInvalid = `${name.toUpperCase()}_HEARTBEAT_CONFIGURATION_INVALID`;
  try {
    const url = process.env[envVar];
    if (!url) throw new HeartbeatConfigurationError(configInvalid);
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new HeartbeatConfigurationError(configInvalid);
    }
    if (parsed.protocol !== "https:" && parsed.hostname !== "127.0.0.1") {
      throw new HeartbeatConfigurationError(configInvalid);
    }
    // Healthchecks-style monitors mark a run failed only when the ping goes to `<url>/fail`.
    const target = new URL(parsed);
    if (status === "failure") {
      target.pathname = `${target.pathname.replace(/\/+$/, "")}/fail`;
    }
    const response = await fetch(target, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status, detail }),
      cache: "no-store",
      signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(
        JSON.stringify({ event: failureEvent, heartbeat: status, httpStatus: response.status }),
      );
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        event: failureEvent,
        heartbeat: status,
        error:
          error instanceof HeartbeatConfigurationError
            ? error.message
            : error instanceof Error
              ? error.name
              : "unknown",
      }),
    );
  }
}
