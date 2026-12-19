import { redirect } from "next/navigation";
import { loadSignupsAdminPage } from "@/lib/admin-tab-page";

export const dynamic = "force-dynamic";

export default async function SignupsIndexPage() {
  await loadSignupsAdminPage();
  redirect("/admin/signups/forms");
}
