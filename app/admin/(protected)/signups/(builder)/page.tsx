import { redirect } from "next/navigation";
import { loadSignupsAdminPage } from "@/lib/admin-tab-page";

export const dynamic = "force-dynamic";

// SIGNUPS P8: the section opens on the sign-ups list. Clubs without signups_v2 are sent to /admin by
// loadSignupsAdminPage() first, as before.
export default async function SignupsIndexPage() {
  await loadSignupsAdminPage();
  redirect("/admin/signups/responses");
}
