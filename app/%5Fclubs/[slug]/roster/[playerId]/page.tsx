import { notFound } from "next/navigation";
import PublicPlayerPage from "@/app/(public)/roster/[playerId]/page";
import { isUuid } from "@/lib/storage-path";

// Per-request on purpose: a random valid UUID renders 200 (not 404), so on-demand ISR would write one Full Route
// Cache entry per UUID. The data loaders underneath stay on the tagged public-club cache.
export const dynamic = "force-dynamic";

export default async function TenantPlayerPage({ params }: { params: Promise<{ slug: string; playerId: string }> }) {
  const { playerId } = await params;
  // Shape first, before any database lookup.
  if (!isUuid(playerId)) notFound();
  return <PublicPlayerPage params={params} />;
}
