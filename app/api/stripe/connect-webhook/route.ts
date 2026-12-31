import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { ContractError } from "@/lib/contract-error";
import {
  handleSignupChargeRefunded,
  handleSignupCheckoutCompleted,
  handleSignupPaymentIntentCanceled,
  handleSignupPaymentIntentSucceeded,
  isSignupConnectEvent,
  isSignupRefundCharge,
  retrieveRefundCharge,
  signupEventDigestSource,
  type SignupWebhookInput,
  type SignupWebhookResult,
} from "@/lib/signups/stripe-payment-service";
import { getStripeClient } from "@/lib/stripe-client";
import { mapConnectAccountStatus } from "@/lib/stripe-connect";
import {
  applyConnectAccountEvent,
  getClubConnectRecordByAccount,
  recordStripeEventRejection,
  stripeEventExists,
} from "@/lib/stripe-connect-accounts";
import { getStripeRegistrationRuntimeConfig } from "@/lib/stripe-config";
import { verifyWebhookEvent } from "@/lib/stripe-event-routing";

export const runtime = "nodejs";

const REQUIRED_EVENTS = new Set<Stripe.Event.Type>([
  "checkout.session.completed",
  "charge.refunded",
  "account.updated",
  // Sign-ups v2: manual capture and cancel emit no session-level event.
  "payment_intent.succeeded",
  "payment_intent.canceled",
]);

function infrastructureFailure(error: unknown) {
  console.error("Stripe Connect webhook infrastructure failure", error);
  return NextResponse.json(
    { error: "CONNECT_EVENT_PROCESSING_FAILED" },
    { status: 500 },
  );
}

function ignored() {
  return NextResponse.json({ received: true, ignored: true });
}

/** Money moved on a club's Stripe account outside Sign-ups: leave a trace, IDs only. */
function ignoredPayment(event: Stripe.Event) {
  console.log(JSON.stringify({
    event: "stripe_connect.ignored_payment",
    id: event.id,
    type: event.type,
    account: event.account ?? null,
  }));
  return ignored();
}

function signupResponse(result: SignupWebhookResult) {
  return NextResponse.json(result.body, { status: result.status });
}

function signupInput(
  event: Stripe.Event,
  stripe: ReturnType<typeof getStripeClient>,
  stripeAccountId: string,
  clubId: string,
  ledgerEnvironment: "test" | "production",
): SignupWebhookInput {
  return {
    event,
    stripe,
    stripeAccountId,
    clubId,
    ledgerEnvironment,
    payloadDigest: createHash("sha256").update(signupEventDigestSource(event)).digest("hex"),
  };
}

type ConnectedClub = { stripeAccountId: string; clubId: string };

/** The club behind the event's connected account, or the response that refuses the event. */
async function connectedClub(
  event: Stripe.Event,
  ledgerEnvironment: "test" | "production",
): Promise<ConnectedClub | NextResponse> {
  const stripeAccountId = typeof event.account === "string" ? event.account : null;
  if (!stripeAccountId) {
    return NextResponse.json({ error: "CONNECTED_ACCOUNT_REQUIRED" }, { status: 400 });
  }
  try {
    const record = await getClubConnectRecordByAccount(stripeAccountId);
    if (!record || record.environment !== ledgerEnvironment) {
      return NextResponse.json({ error: "UNKNOWN_CONNECTED_ACCOUNT" }, { status: 400 });
    }
    return { stripeAccountId, clubId: record.club_id };
  } catch (error) {
    return infrastructureFailure(error);
  }
}

/**
 * Sign-ups v2 events never touch the stripe_events ledger: they are claimed in
 * onzio_private.payment_provider_events by lib/signups/stripe-payment-service.ts.
 */
async function handleSignupEvent(
  event: Stripe.Event,
  stripe: ReturnType<typeof getStripeClient>,
  ledgerEnvironment: "test" | "production",
) {
  const club = await connectedClub(event, ledgerEnvironment);
  if (club instanceof NextResponse) return club;
  const input = signupInput(event, stripe, club.stripeAccountId, club.clubId, ledgerEnvironment);
  if (event.type === "checkout.session.completed") {
    return signupResponse(await handleSignupCheckoutCompleted(input));
  }
  if (event.type === "payment_intent.succeeded") {
    return signupResponse(await handleSignupPaymentIntentSucceeded(input));
  }
  return signupResponse(await handleSignupPaymentIntentCanceled(input));
}

/**
 * A sign-ups refund is recognised canonically (its metadata or a recorded sign-ups payment). Any
 * other refund on the club's own Stripe account is not ours and leaves no ledger row.
 */
async function handleRefundEvent(
  event: Stripe.ChargeRefundedEvent,
  stripe: ReturnType<typeof getStripeClient>,
  ledgerEnvironment: "test" | "production",
) {
  const club = await connectedClub(event, ledgerEnvironment);
  if (club instanceof NextResponse) return club;
  try {
    const charge = await retrieveRefundCharge(stripe, event.data.object.id, club.stripeAccountId);
    if (!(await isSignupRefundCharge(charge, club.clubId))) return ignoredPayment(event);
    return signupResponse(await handleSignupChargeRefunded({
      ...signupInput(event, stripe, club.stripeAccountId, club.clubId, ledgerEnvironment),
      charge,
    }));
  } catch (error) {
    return infrastructureFailure(error);
  }
}

/** Keeps onzio.club_stripe_connect current; Sign-ups refuses cards without charges_enabled. */
async function handleAccountUpdated(
  event: Stripe.AccountUpdatedEvent,
  payload: string,
  stripe: ReturnType<typeof getStripeClient>,
  config: ReturnType<typeof getStripeRegistrationRuntimeConfig>,
) {
  try {
    if (await stripeEventExists(event.id)) {
      return NextResponse.json({ received: true, rejected: "DUPLICATE_EVENT" });
    }
  } catch (error) {
    return infrastructureFailure(error);
  }
  const club = await connectedClub(event, config.ledgerEnvironment);
  if (club instanceof NextResponse) return club;
  const payloadDigest = createHash("sha256").update(payload).digest("hex");
  const stripeCreatedAt = new Date(event.created * 1000).toISOString();
  try {
    const account = await stripe.accounts.retrieve(club.stripeAccountId);
    const status = mapConnectAccountStatus(account, config);
    if (
      status.stripeAccountId !== club.stripeAccountId ||
      account.metadata?.onzio_club_id !== club.clubId ||
      account.metadata?.onzio_deploy_environment !== config.environment
    ) {
      throw new ContractError("CONNECT_ACCOUNT_MISMATCH");
    }
    const result = await applyConnectAccountEvent({
      eventId: event.id,
      stripeCreatedAt,
      clubId: club.clubId,
      stripeAccountId: club.stripeAccountId,
      chargesEnabled: status.chargesEnabled,
      detailsSubmitted: status.detailsSubmitted,
      payoutsEnabled: status.payoutsEnabled,
      payloadDigest,
    });
    return NextResponse.json({ received: true, result });
  } catch (error) {
    if (!(error instanceof ContractError)) return infrastructureFailure(error);
    try {
      await recordStripeEventRejection({
        eventId: event.id,
        eventType: event.type,
        stripeCreatedAt,
        clubId: club.clubId,
        payloadDigest,
        rejectionCode: error.code,
      });
    } catch {
      return NextResponse.json({ error: "CONNECT_REJECTION_LEDGER_FAILED" }, { status: 500 });
    }
    return NextResponse.json({ received: true, rejected: error.code });
  }
}

export async function POST(request: Request) {
  let config: ReturnType<typeof getStripeRegistrationRuntimeConfig>;
  try {
    config = getStripeRegistrationRuntimeConfig();
  } catch {
    return NextResponse.json(
      { error: "CONNECT_WEBHOOK_CONFIGURATION_INVALID" },
      { status: 500 },
    );
  }

  const payload = await request.text();
  const signature = request.headers.get("stripe-signature") ?? "";
  let event: Stripe.Event;
  try {
    event = verifyWebhookEvent({
      payload,
      signature,
      secret: config.webhookSecret,
    });
  } catch {
    return NextResponse.json({ error: "INVALID_SIGNATURE" }, { status: 400 });
  }
  const expectedLivemode = config.ledgerEnvironment === "production";
  if (event.livemode !== expectedLivemode) {
    return NextResponse.json(
      { error: "STRIPE_EVENT_MODE_MISMATCH" },
      { status: 400 },
    );
  }
  if (!REQUIRED_EVENTS.has(event.type)) return ignored();
  const stripe = getStripeClient();
  if (isSignupConnectEvent(event)) {
    return handleSignupEvent(event, stripe, config.ledgerEnvironment);
  }
  if (event.type === "charge.refunded") {
    return handleRefundEvent(event, stripe, config.ledgerEnvironment);
  }
  if (event.type === "account.updated") {
    return handleAccountUpdated(event, payload, stripe, config);
  }
  // A checkout on the club's own Stripe account that Sign-ups did not start.
  return ignoredPayment(event);
}
