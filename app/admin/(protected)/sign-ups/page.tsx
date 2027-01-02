import { redirect } from "next/navigation";
import { retiredAdminRouteClub } from "@/lib/retired-admin-route";

// Retired reimagined-admin address. /admin/signups itself sends a club without Sign-ups to the dashboard.
export const dynamic = "force-dynamic";

export default async function RetiredAdminPage(): Promise<never> {
  await retiredAdminRouteClub({ requireAdmin: false });
  redirect("/admin/signups");
}
