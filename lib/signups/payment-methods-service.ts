import { createClient } from "@/lib/supabase-server";
import type { ClubPaymentMethod, SavePaymentMethodRequest } from "@/lib/signups/payment-methods-schema";
import type { SignupsDatabaseError } from "@/lib/signups/rpc-errors";

// Ways to pay reads and the one write, all through the signed-in person's own client: staff RLS
// read policies for the tables, and onzio.save_club_payment_method (owners and admins, audited
// receipts) for every change. Stripe Connect status is read only; /api/stripe/connect owns it.

// The user-scoped server client (lib/supabase-server.ts). Typed loosely: the generated types do
// not cover every sign-ups object, and every row is parsed below.
type UserClient = Awaited<ReturnType<typeof createClient>>;

export type RpcResult<T> = { data: T | null; error: SignupsDatabaseError | null };

export type StripeConnectStatus = {
  connected: boolean;
  chargesEnabled: boolean;
  detailsSubmitted: boolean;
  payoutsEnabled: boolean;
};

export const NOT_CONNECTED: StripeConnectStatus = Object.freeze({
  connected: false,
  chargesEnabled: false,
  detailsSubmitted: false,
  payoutsEnabled: false,
});

const METHOD_COLUMNS = "id, revision, kind, provider, label, instructions, link_url, enabled, position";

export class SignupsReadError extends Error {
  constructor(readonly source: string) {
    super(`${source} read failed`);
    this.name = "SignupsReadError";
  }
}

export function parsePaymentMethodRow(row: Record<string, unknown>): ClubPaymentMethod {
  return {
    id: String(row.id),
    revision: Number(row.revision),
    kind: row.kind === "provider" ? "provider" : "manual",
    provider: row.provider === "stripe" || row.provider === "square" || row.provider === "paypal" ? row.provider : null,
    label: String(row.label ?? ""),
    instructions: typeof row.instructions === "string" ? row.instructions : null,
    link_url: typeof row.link_url === "string" ? row.link_url : null,
    enabled: row.enabled === true,
    position: typeof row.position === "number" ? row.position : 0,
  };
}

export async function listClubPaymentMethods(supabase: UserClient, clubId: string): Promise<ClubPaymentMethod[]> {
  const { data, error } = await supabase
    .schema("onzio")
    .from("club_payment_methods")
    .select(METHOD_COLUMNS)
    .eq("club_id", clubId)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) throw new SignupsReadError("club_payment_methods");
  return ((data ?? []) as Record<string, unknown>[]).map(parsePaymentMethodRow);
}

export async function readStripeConnectStatus(supabase: UserClient, clubId: string): Promise<StripeConnectStatus> {
  const { data, error } = await supabase
    .schema("onzio")
    .from("club_stripe_connect")
    .select("charges_enabled, details_submitted, payouts_enabled")
    .eq("club_id", clubId)
    .maybeSingle();
  if (error) throw new SignupsReadError("club_stripe_connect");
  if (!data) return NOT_CONNECTED;
  const row = data as Record<string, unknown>;
  return {
    connected: true,
    chargesEnabled: row.charges_enabled === true,
    detailsSubmitted: row.details_submitted === true,
    payoutsEnabled: row.payouts_enabled === true,
  };
}

/**
 * Creates or updates one way to pay on the signed-in person's own client (created here from the
 * request cookies, never the service role). Call only from a route handler, after
 * requireSignupsAdminAuthorization.
 */
export async function saveClubPaymentMethod(
  clubId: string,
  request: SavePaymentMethodRequest,
  operationId: string,
): Promise<RpcResult<Record<string, unknown>>> {
  const rpcClient = await createClient();
  const { data, error } = await rpcClient.schema("onzio").rpc("save_club_payment_method", {
    p_club_id: clubId,
    p_request: request,
    p_operation_id: operationId,
  });
  return { data: (data ?? null) as Record<string, unknown> | null, error: (error ?? null) as SignupsDatabaseError | null };
}
