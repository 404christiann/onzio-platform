import { redactUrlSecrets } from "@/lib/analytics-redaction";

// Speed Insights reports the page URL and route to Vercel. Club pages carry private values in the query
// string, fragments and two token paths, so only the origin and a redacted path leave the browser.
export function stripSpeedInsightsUrl<T extends { url: string; route?: string }>(event: T): T | null {
  try {
    const url = redactUrlSecrets(event.url.split("#")[0].split("?")[0]);
    return event.route ? { ...event, url, route: redactUrlSecrets(event.route) } : { ...event, url };
  } catch {
    return null;
  }
}
