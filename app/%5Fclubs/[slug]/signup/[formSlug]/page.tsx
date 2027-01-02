import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicSignupFormClient } from "@/components/signups/PublicSignupFormClient";
import { isPublicSiteOpen } from "@/lib/club-access";
import { getClubContext } from "@/lib/club-context";
import { DEFAULT_CLUB_TIME_ZONE } from "@/lib/club-time";
import { ContractError } from "@/lib/contract-error";
import { failOpen } from "@/lib/fail-open";
import { readPublicClubTimeZone } from "@/lib/public-club-time-zone";
import { loadPublicSignupForm } from "@/lib/signup-public-service";
import { formatFormDate } from "@/lib/signups/form-dates";
import { signupFormSlugSchema } from "@/lib/signups/public-contracts";

// Per-visitor form with live capacity: never cached, never indexed.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign up",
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

export default async function SignupFormPage({
  params,
}: {
  params: Promise<{ slug: string; formSlug: string }>;
}) {
  const { slug, formSlug } = await params;
  const club = await publicClub(slug);
  if (!signupFormSlugSchema.safeParse(formSlug).success) notFound();
  const state = await loadPublicSignupForm({ clubId: club.id, formSlug });

  switch (state.status) {
    case "open":
      return <PublicSignupFormClient clubName={club.name} form={state.form} />;
    case "scheduled": {
      const timeZone = await failOpen("time zone", () => readPublicClubTimeZone(club.id), DEFAULT_CLUB_TIME_ZONE);
      const opens = formatFormDate(state.form.opensAt, "open", timeZone);
      return (
        <StateMessage clubName={club.name} title={`Sign-ups open on ${opens}`}>
          {`${state.form.title} is not taking sign-ups yet. Come back on ${opens} to sign up.`}
        </StateMessage>
      );
    }
    case "closed":
      return (
        <StateMessage clubName={club.name} title="Sign-ups closed">
          {`${state.form.title} is no longer taking sign-ups. Contact the club if you have questions.`}
        </StateMessage>
      );
    case "unavailable":
      return (
        <StateMessage clubName={club.name} title="Sign-ups unavailable">
          {`${state.form.title} cannot take sign-ups right now. Contact the club for help.`}
        </StateMessage>
      );
    default:
      return (
        <StateMessage clubName={club.name} title="Form not found">
          This sign-up form is not available. Check the link you were given.
        </StateMessage>
      );
  }
}
