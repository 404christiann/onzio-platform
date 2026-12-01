"use client";

import { SpeedInsights } from "@vercel/speed-insights/next";
import { stripSpeedInsightsUrl } from "@/lib/club-speed-insights";

// beforeSend is a function, so it must be bound on the client: a server layout cannot pass it across the boundary.
export function ClubSpeedInsights() {
  return <SpeedInsights beforeSend={stripSpeedInsightsUrl} />;
}
