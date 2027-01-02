import type { ReactNode } from "react";
import { SignupsShell } from "@/components/admin/signups/SignupsShell";
import { canSeeSignupsAssistant } from "@/lib/admin-route-manifest";
import { loadSignupsAdminPage } from "@/lib/admin-tab-page";

// SIGNUPS P3: every /admin/signups/** page. Clubs without admin_flags.signups_v2 go to /admin.

export const dynamic = "force-dynamic";

export default async function SignupsLayout({ children }: { children: ReactNode }) {
  const { canEdit, access } = await loadSignupsAdminPage();
  return <SignupsShell readOnly={!canEdit} showAssistant={canSeeSignupsAssistant(access)}>{children}</SignupsShell>;
}
