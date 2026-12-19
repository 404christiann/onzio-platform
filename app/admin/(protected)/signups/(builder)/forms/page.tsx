import { FormsList } from "@/components/admin/signups/forms/FormsList";
import { SignupsLoadError } from "@/components/admin/signups/forms/SignupsLoadError";
import { loadSignupsAdminPage } from "@/lib/admin-tab-page";
import { listForms, type FormSummary } from "@/lib/signups/forms-service";

export const dynamic = "force-dynamic";

export default async function SignupsFormsPage() {
  const { supabase, club, canEdit } = await loadSignupsAdminPage();
  let forms: FormSummary[];
  try {
    forms = await listForms(supabase, club.id);
  } catch {
    return <SignupsLoadError what="your forms" />;
  }
  return <FormsList forms={forms} canEdit={canEdit} />;
}
