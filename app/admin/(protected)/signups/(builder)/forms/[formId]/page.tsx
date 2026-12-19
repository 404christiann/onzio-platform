import { notFound } from "next/navigation";
import { FormBuilder } from "@/components/admin/signups/forms/FormBuilder";
import { SignupsLoadError } from "@/components/admin/signups/forms/SignupsLoadError";
import { loadSignupsAdminPage } from "@/lib/admin-tab-page";
import { isUuid } from "@/lib/signups/admin-auth";
import { listWaiverOptions, loadFormDetail } from "@/lib/signups/forms-service";
import { listClubPaymentMethods } from "@/lib/signups/payment-methods-service";

export const dynamic = "force-dynamic";

export default async function SignupFormPage({ params }: { params: Promise<{ formId: string }> }) {
  const { supabase, club, canEdit } = await loadSignupsAdminPage();
  const { formId } = await params;
  if (!isUuid(formId)) notFound();
  let data;
  try {
    const [form, paymentMethods, waivers] = await Promise.all([
      loadFormDetail(supabase, club.id, formId.toLowerCase()),
      listClubPaymentMethods(supabase, club.id),
      listWaiverOptions(supabase, club.id),
    ]);
    data = { form, paymentMethods, waivers };
  } catch {
    return <SignupsLoadError what="this form" />;
  }
  if (!data.form) notFound();
  // Keyed by form: moving to another form starts a fresh builder. Within one form the builder
  // reloads itself after every change.
  return (
    <FormBuilder
      key={data.form.id}
      mode="edit"
      initial={data.form}
      paymentMethods={data.paymentMethods}
      waivers={data.waivers}
      canEdit={canEdit}
    />
  );
}
