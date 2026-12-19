import { SignupsLoadError } from "@/components/admin/signups/forms/SignupsLoadError";
import { WaysToPay } from "@/components/admin/signups/payment-methods/WaysToPay";
import { loadSignupsAdminPage } from "@/lib/admin-tab-page";
import { listClubPaymentMethods, readStripeConnectStatus } from "@/lib/signups/payment-methods-service";

export const dynamic = "force-dynamic";

export default async function SignupsPaymentMethodsPage() {
  const { supabase, club, canEdit } = await loadSignupsAdminPage();
  let data;
  try {
    const [paymentMethods, stripeConnect] = await Promise.all([
      listClubPaymentMethods(supabase, club.id),
      readStripeConnectStatus(supabase, club.id),
    ]);
    data = { paymentMethods, stripeConnect };
  } catch {
    return <SignupsLoadError what="your ways to pay" />;
  }
  return <WaysToPay initialMethods={data.paymentMethods} initialStripeConnect={data.stripeConnect} canEdit={canEdit} />;
}
