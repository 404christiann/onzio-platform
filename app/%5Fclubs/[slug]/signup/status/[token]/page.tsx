import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicSignupStatusView } from "@/components/signups/PublicSignupStatusView";
import { isPublicSiteOpen } from "@/lib/club-access";
import { getClubContext } from "@/lib/club-context";
import { ContractError } from "@/lib/contract-error";
import { loadPublicSignupStatus } from "@/lib/signup-public-service";

// Tokenized, per-visitor page: never cached, never indexed.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign-up status",
};

async function publicClub(slug: string) {
  try {
    const club = await getClubContext({ slug });
    if (club.lifecycle !== "active" || !isPublicSiteOpen(club.publicAccess)) notFound();
    return club;
  } catch (error) {
    if (error instanceof ContractError) notFound();
    throw error;
  }
}

export default async function SignupStatusPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ slug, token }, query] = await Promise.all([params, searchParams]);
  const club = await publicClub(slug);
  const method = typeof query.method === "string" ? query.method : null;
  const state = await loadPublicSignupStatus({
    clubId: club.id,
    rawToken: token,
    preferredMethodId: method,
    checkoutReturned: query.checkout === "success",
  });
  // An unknown token, or one that belongs to another club, is the same plain 404.
  if (state.status !== "found") notFound();
  return <PublicSignupStatusView clubName={club.name} view={state.view} statusToken={token} />;
}
