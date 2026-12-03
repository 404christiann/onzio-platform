import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PaymentStatusCard, PaymentStatusSkeleton } from "@/components/admin/payments/PaymentStatusCard";
import { AdminPage, AdminPageHeader } from "@/components/admin/AdminPage";
import { getClubContext, readClubAccess } from "@/lib/club-context";
import { getConfiguredStripePriceLabel } from "@/lib/stripe-price";
import { createClient } from "@/lib/supabase-server";
import {
  resolvePaymentsUiState,
  type SubscriptionMirrorRow,
} from "@/lib/stripe-subscription-state";

export default function PaymentsPage() {
  return (
    <Suspense fallback={<PaymentsSkeleton />}>
      <PaymentsPageContent />
    </Suspense>
  );
}

function PaymentsSkeleton() {
  return (
    <AdminPage className="max-w-4xl">
      <AdminPageHeader title="Payments" description="Subscription and billing." />
      <PaymentStatusSkeleton />
    </AdminPage>
  );
}

async function PaymentsPageContent() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/admin/login");

  const requestHeaders = await headers();
  const club = await getClubContext({
    hostname: requestHeaders.get("host") ?? "",
    userId: user.id,
  });
  if (club.role !== "owner" || club.lifecycle === "archived") {
    redirect("/admin/login?error=owner_required");
  }

  const { data: subscription } = await supabase
    .schema("onzio")
    .from("club_subscriptions")
    .select(
      "stripe_customer_id,stripe_subscription_id,status,cancel_at_period_end,paid_through,grace_ends_at",
    )
    .eq("club_id", club.id)
    .maybeSingle();
  const mirrorRow: SubscriptionMirrorRow = subscription
    ? {
        stripe_customer_id: subscription.stripe_customer_id,
        stripe_subscription_id: subscription.stripe_subscription_id,
        status: subscription.status,
        cancel_at_period_end: subscription.cancel_at_period_end,
        current_period_end: subscription.paid_through,
        grace_ends_at: subscription.grace_ends_at,
      }
    : null;
  // Whether the database decider says the public site is open now (it counts
  // operator grace extensions, which the subscription row does not show).
  // Copy only; on any failure siteOpen is undefined and the card uses the
  // subscription facts alone.
  const access = await readClubAccess(supabase.schema("onzio"), club.id);
  const siteOpen = access === undefined ? undefined : access.publicSite === "open";
  const uiState = resolvePaymentsUiState(mirrorRow, new Date(), { siteOpen });
  const priceLabel = await getConfiguredStripePriceLabel(club.stripePriceId);

  return (
    <AdminPage className="max-w-4xl">
      <AdminPageHeader
        title="Payments"
        description={`${club.name} subscription and billing.`}
      />

      <PaymentStatusCard
        uiState={uiState}
        priceLabel={priceLabel}
        clubName={club.name}
        clubKind={club.kind}
      />
    </AdminPage>
  );
}
