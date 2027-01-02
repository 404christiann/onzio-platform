import { InfrastructureError } from "@/lib/infrastructure-error";
import { getRegistrationLedgerEnvironment } from "@/lib/stripe-config";
import { createServiceRoleClient } from "@/lib/supabase-service-role";

// Each club's connected Stripe account (onzio.club_stripe_connect) and the onzio.stripe_events ledger
// behind it, on the service-role boundary. Shared by payment set-up, Sign-ups and the Connect webhook.

export type ClubConnectRecord = {
  club_id: string;
  stripe_account_id: string;
  environment: "test" | "production";
  charges_enabled: boolean;
  details_submitted: boolean;
  payouts_enabled: boolean;
};

function serviceSchema() {
  return createServiceRoleClient().schema("onzio");
}

function databaseFailure(code: string, cause?: { message?: string } | null): never {
  throw new InfrastructureError(code, cause);
}

export async function getClubConnectRecord(
  clubId: string,
): Promise<ClubConnectRecord | null> {
  const { data, error } = await serviceSchema()
    .from("club_stripe_connect")
    .select(
      "club_id,stripe_account_id,environment,charges_enabled,details_submitted,payouts_enabled",
    )
    .eq("club_id", clubId)
    .maybeSingle();
  if (error) databaseFailure("STRIPE_CONNECT_READ_FAILED", error);
  return data as ClubConnectRecord | null;
}

export async function saveClubConnectRecord(input: ClubConnectRecord): Promise<void> {
  const { error } = await serviceSchema()
    .from("club_stripe_connect")
    .upsert(input, { onConflict: "club_id" });
  if (error) databaseFailure("STRIPE_CONNECT_WRITE_FAILED", error);
}

export async function getClubConnectRecordByAccount(
  stripeAccountId: string,
): Promise<ClubConnectRecord | null> {
  const { data, error } = await serviceSchema()
    .from("club_stripe_connect")
    .select(
      "club_id,stripe_account_id,environment,charges_enabled,details_submitted,payouts_enabled",
    )
    .eq("stripe_account_id", stripeAccountId)
    .maybeSingle();
  if (error) databaseFailure("STRIPE_CONNECT_READ_FAILED", error);
  return data as ClubConnectRecord | null;
}

export async function stripeEventExists(eventId: string): Promise<boolean> {
  const { data, error } = await serviceSchema()
    .from("stripe_events")
    .select("id")
    .eq("id", eventId)
    .maybeSingle();
  if (error) databaseFailure("STRIPE_EVENT_READ_FAILED", error);
  return Boolean(data);
}

export async function recordStripeEventRejection(input: {
  eventId: string;
  eventType: string;
  stripeCreatedAt: string;
  clubId: string;
  payloadDigest: string;
  rejectionCode: string;
}): Promise<void> {
  const { error } = await serviceSchema().rpc("record_stripe_rejection", {
    p_event_id: input.eventId,
    p_event_type: input.eventType,
    p_stripe_created_at: input.stripeCreatedAt,
    p_environment: getRegistrationLedgerEnvironment(),
    p_club_id: input.clubId,
    p_payload_digest: input.payloadDigest,
    p_rejection_code: input.rejectionCode,
  });
  if (error) databaseFailure("STRIPE_REJECTION_LEDGER_FAILED", error);
}

export async function applyConnectAccountEvent(input: {
  eventId: string;
  stripeCreatedAt: string;
  clubId: string;
  stripeAccountId: string;
  chargesEnabled: boolean;
  detailsSubmitted: boolean;
  payoutsEnabled: boolean;
  payloadDigest: string;
}) {
  const { data, error } = await serviceSchema().rpc(
    "apply_connect_account_event",
    {
      p_event_id: input.eventId,
      p_event_type: "account.updated",
      p_stripe_created_at: input.stripeCreatedAt,
      p_environment: getRegistrationLedgerEnvironment(),
      p_club_id: input.clubId,
      p_stripe_account_id: input.stripeAccountId,
      p_charges_enabled: input.chargesEnabled,
      p_details_submitted: input.detailsSubmitted,
      p_payouts_enabled: input.payoutsEnabled,
      p_payload_digest: input.payloadDigest,
    },
  );
  if (error) databaseFailure("CONNECT_ACCOUNT_EVENT_FAILED", error);
  return data;
}
