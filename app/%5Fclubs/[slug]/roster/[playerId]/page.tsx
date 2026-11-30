import PublicPlayerPage from "@/app/(public)/roster/[playerId]/page";
import { isUuid } from "@/lib/storage-path";
import { uncachedNotFound } from "@/lib/uncached-not-found";

export async function generateStaticParams() {
  return [];
}

export default async function TenantPlayerPage({ params }: { params: Promise<{ slug: string; playerId: string }> }) {
  const { playerId } = await params;
  // Shape first, before any database lookup.
  if (!isUuid(playerId)) uncachedNotFound();
  return <PublicPlayerPage params={params} />;
}
