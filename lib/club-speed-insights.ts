// Speed Insights reports the page URL to Vercel. Club pages carry private values in the query string
// (registration status ?token=, ?checkout=, utm params) and fragments, so only origin and path leave the browser.
export function stripSpeedInsightsUrl<T extends { url: string }>(event: T): T {
  const url = event.url.split("#")[0].split("?")[0];
  return { ...event, url };
}
