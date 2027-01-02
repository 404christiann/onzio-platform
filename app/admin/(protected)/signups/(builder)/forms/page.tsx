import { headers } from "next/headers";
import { FormsList } from "@/components/admin/signups/forms/FormsList";
import { SignupsLoadError } from "@/components/admin/signups/forms/SignupsLoadError";
import { loadSignupsAdminPage } from "@/lib/admin-tab-page";
import { listForms, type FormSummary } from "@/lib/signups/forms-service";
import { verifiedClubRequestOrigin } from "@/lib/stripe-config";

export const dynamic = "force-dynamic";

export default async function SignupsFormsPage() {
  const { supabase, club, portal, canEdit } = await loadSignupsAdminPage();
  // Same verified-origin rule as waiver links, so copied form links land on the club's public host.
  const publicOrigin = verifiedClubRequestOrigin({
    primaryDomain: club.primaryDomain,
    clubSlug: club.slug,
    requestHost: (await headers()).get("host"),
  });
  let forms: FormSummary[];
  try {
    forms = await listForms(supabase, club.id);
  } catch {
    return <SignupsLoadError what="your forms" />;
  }
  return <FormsList forms={forms} canEdit={canEdit} publicOrigin={publicOrigin} timeZone={portal.timeZone} />;
}
