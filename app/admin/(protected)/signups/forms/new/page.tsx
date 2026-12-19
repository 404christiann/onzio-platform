import { redirect } from "next/navigation";
import { FormBuilder } from "@/components/admin/signups/forms/FormBuilder";
import { SignupsLoadError } from "@/components/admin/signups/forms/SignupsLoadError";
import { loadSignupsAdminPage } from "@/lib/admin-tab-page";
import { listWaiverOptions } from "@/lib/signups/forms-service";
import { listClubPaymentMethods } from "@/lib/signups/payment-methods-service";

export const dynamic = "force-dynamic";

export default async function NewSignupFormPage() {
  const { supabase, club, canEdit } = await loadSignupsAdminPage();
  if (!canEdit) redirect("/admin/signups/forms");
  let data;
  try {
    const [paymentMethods, waivers] = await Promise.all([
      listClubPaymentMethods(supabase, club.id),
      listWaiverOptions(supabase, club.id),
    ]);
    data = { paymentMethods, waivers };
  } catch {
    return <SignupsLoadError what="the form builder" />;
  }
  return <FormBuilder mode="create" initial={null} paymentMethods={data.paymentMethods} waivers={data.waivers} canEdit />;
}
