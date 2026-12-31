"use client";

import { SpeedInsights } from "@vercel/speed-insights/next";
import { usePathname } from "next/navigation";
import { isTokenPagePath, redactUrlSecrets } from "@/lib/analytics-redaction";
import { stripSpeedInsightsUrl } from "@/lib/club-speed-insights";

// beforeSend is a function, so it must be bound on the client: a server layout cannot pass it across the boundary.
export function ClubSpeedInsights() {
  const pathname = usePathname();
  // The package puts its route on the script tag without passing it to beforeSend, and copies the raw
  // path for any segment it cannot name. On a token page, name the route ourselves.
  const tokenRoute = isTokenPagePath(pathname) ? redactUrlSecrets(pathname) : null;
  return <SpeedInsights beforeSend={stripSpeedInsightsUrl} {...(tokenRoute ? { route: tokenRoute } : {})} />;
}
