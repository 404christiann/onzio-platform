"use client";

import { Analytics } from "@vercel/analytics/react";
import { redactWebAnalyticsEvent } from "@/lib/web-analytics";

// The only Web Analytics mount. A bare script tag would report token pages with their token.
export function VercelWebAnalytics() {
  return <Analytics beforeSend={redactWebAnalyticsEvent} />;
}
