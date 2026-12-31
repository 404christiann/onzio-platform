import { redactUrlSecrets } from "@/lib/analytics-redaction";

// Web Analytics runs on every page. Campaign parameters stay for attribution; tokens, typed values
// and fragments do not leave the browser.
export function redactWebAnalyticsEvent<T extends { url: string }>(event: T): T | null {
  try {
    return { ...event, url: redactUrlSecrets(event.url.split("#")[0]) };
  } catch {
    return null;
  }
}
