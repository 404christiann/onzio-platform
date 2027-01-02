import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SignupsShell } from "@/components/admin/signups/SignupsShell";
import { WaiversManagerClient } from "@/components/admin/waivers/WaiversManagerClient";
import { readAdminPortal } from "@/lib/admin-portal";
import { canSeeSignupsAssistant, SIGNUPS_V2_FLAG } from "@/lib/admin-route-manifest";
import { canMutateClubContent } from "@/lib/admin-tab-page";
import { requireFreshClubSession } from "@/lib/auth-session";
import { getClubContext } from "@/lib/club-context";
import {
  buildDefaultWaiverText,
  WAIVER_LEGAL_HINT,
} from "@/lib/waiver-template";
import { createClient } from "@/lib/supabase-server";
// The write-free read module: the admin import graph must not reach a write on a passed-in client.
import { listClubWaivers } from "@/lib/waiver-admin-queries";
import type { WaiverListItem } from "@/lib/waiver-contracts";

// Session, tenant and role are resolved on the server from the host and the signed-in person;
// every write goes through /api/admin/waivers, which checks them again.
// SIGNUPS P8: signups_v2 only picks the frame (inside the Sign-ups shell, or standalone as before).
// It is never a gate here: waivers stay open to every owner and admin, flag or not.

export const dynamic = "force-dynamic";

export default async function WaiversAdminPage() {
  const supabase = await createClient();
  const { userId } = await requireFreshClubSession(supabase);
  const requestHeaders = await headers();
  const club = await getClubContext({ hostname: requestHeaders.get("host") ?? "", userId });
  if (club.role !== "owner" && club.role !== "admin") {
    redirect("/admin/login?error=not_authorized");
  }

  let waivers: WaiverListItem[] = [];
  let loadError: string | null = null;
  try {
    waivers = await listClubWaivers(supabase, club.id);
  } catch {
    loadError = "Your waivers could not be loaded. Refresh the page to try again.";
  }
  const portal = await readAdminPortal(supabase, club.id);

  if (portal.flags[SIGNUPS_V2_FLAG] === true) {
    return (
      <SignupsShell
        readOnly={!canMutateClubContent(club)}
        showAssistant={canSeeSignupsAssistant({ role: club.role, adminFlags: portal.flags })}
      >
        <WaiversManagerClient
          embedded
          clubName={club.name}
          initialWaivers={waivers}
          starterBody={buildDefaultWaiverText(club.name)}
          legalHint={WAIVER_LEGAL_HINT}
          loadError={loadError}
        />
      </SignupsShell>
    );
  }

  return (
    <WaiversManagerClient
      clubName={club.name}
      initialWaivers={waivers}
      starterBody={buildDefaultWaiverText(club.name)}
      legalHint={WAIVER_LEGAL_HINT}
      loadError={loadError}
    />
  );
}
