import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  PublicWaiverReceiptView,
  PublicWaiverSignClient,
} from "@/components/waivers/PublicWaiverSignClient";
import { isPublicSiteOpen } from "@/lib/club-access";
import { getClubContext } from "@/lib/club-context";
import { ContractError } from "@/lib/contract-error";
import { resolveStandaloneWaiverByToken } from "@/lib/waiver-service";

// Tokenized, per-visitor page: never cached, never indexed.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign waiver",
};

function StateMessage({ clubName, title, children }: { clubName: string; title: string; children: string }) {
  return (
    <section className="mx-auto max-w-2xl px-5 py-14 sm:px-8 sm:py-20">
      <p className="font-display text-xs font-bold uppercase tracking-[0.18em] text-[var(--color-red)]">{clubName}</p>
      <h1 className="mt-3 font-display text-4xl font-black uppercase leading-[0.95] text-[var(--color-black)] sm:text-5xl">{title}</h1>
      <p className="mt-6 font-body text-lg leading-relaxed text-black/70">{children}</p>
    </section>
  );
}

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

export default async function WaiverSigningPage({
  params,
}: {
  params: Promise<{ slug: string; token: string }>;
}) {
  const { slug, token } = await params;
  const club = await publicClub(slug);
  const state = await resolveStandaloneWaiverByToken({ clubId: club.id, rawToken: token });

  switch (state.status) {
    case "ready":
      return (
        <PublicWaiverSignClient
          clubName={club.name}
          token={token}
          view={{ request: state.request, waiver: state.waiver, version: state.version }}
        />
      );
    case "already_signed":
      return <PublicWaiverReceiptView clubName={club.name} receipt={state.receipt} />;
    case "expired":
      return (
        <StateMessage clubName={club.name} title="Link expired">
          This waiver link has expired. Ask the club to send you a new link.
        </StateMessage>
      );
    case "revoked":
      return (
        <StateMessage clubName={club.name} title="Link no longer active">
          This waiver link was cancelled by the club. Contact the club if you still need to sign.
        </StateMessage>
      );
    case "unavailable":
      return (
        <StateMessage clubName={club.name} title="Waiver unavailable">
          This waiver is not available to sign right now. Contact the club for help.
        </StateMessage>
      );
    default:
      return (
        <StateMessage clubName={club.name} title="Link not found">
          This waiver link is not valid. Check that you copied the full link from your email.
        </StateMessage>
      );
  }
}
