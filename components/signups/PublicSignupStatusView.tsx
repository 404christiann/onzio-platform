import type { ReactNode } from "react";

import { PublicSignupPayNow } from "@/components/signups/PublicSignupPayNow";
import {
  formatUsdCents,
  SIGNUP_PENDING_PAYMENT_NOTICE,
  type PublicSignupStatusView as StatusView,
  type SignupSpotStatus,
} from "@/lib/signups/public-contracts";

function formatTimestamp(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";
}

const BANNER: Record<SignupSpotStatus, { title: string; className: string }> = {
  confirmed: { title: "Spot confirmed", className: "border-emerald-300 bg-emerald-50 text-emerald-900" },
  hold_in_progress: { title: "Payment hold in progress", className: "border-sky-300 bg-sky-50 text-sky-900" },
  pending_payment: { title: SIGNUP_PENDING_PAYMENT_NOTICE, className: "border-amber-300 bg-amber-50 text-amber-900" },
  cancelled: { title: "Sign-up cancelled", className: "border-gray-300 bg-gray-100 text-gray-800" },
};

const FULL_BANNER = {
  title: "Full — the spots ran out before this sign-up was paid. Any card payment is returned to you automatically.",
  className: "border-gray-300 bg-gray-100 text-gray-800",
};
const CONFIRMING_BANNER = {
  title: "We are confirming your payment. Reload this page in a minute.",
  className: "border-sky-300 bg-sky-50 text-sky-900",
};

function bannerFor(view: Pick<StatusView, "spotStatus" | "isFull" | "onlinePayment">) {
  if (view.isFull) return FULL_BANNER;
  if (view.onlinePayment === "confirming") return CONFIRMING_BANNER;
  return BANNER[view.spotStatus];
}

const PAYMENT_STATUS_LABEL = { unpaid: "Unpaid", paid: "Paid", refunded: "Refunded", waived: "Waived" } as const;

type SummaryRow = { id: string; label: string; value: ReactNode; pii?: boolean };

export function buildSignupStatusSummaryRows(clubName: string, view: StatusView): SummaryRow[] {
  return [
    { id: "meta:club", label: "Club", value: clubName },
    { id: "meta:form", label: "Form", value: view.formTitle },
    { id: "meta:participant", label: "Participant", value: view.participantType === "minor" ? "Youth / Minor" : "Adult" },
    { id: "meta:submitted", label: "Submitted", value: formatTimestamp(view.submittedAt) },
    { id: "meta:contact_email", label: "Contact email", value: view.contactEmail, pii: true },
    ...(view.priceLabel && view.amountCents !== null
      ? [{ id: "meta:price", label: "Price", value: `${view.priceLabel} — ${formatUsdCents(view.amountCents)}` }]
      : []),
    ...view.answers.map((answer) => ({
      id: `answer:${answer.key}`,
      label: answer.label,
      value: answer.value,
      pii: true,
    })),
  ];
}

function Rows({ rows }: { rows: SummaryRow[] }) {
  return (
    <dl className="divide-y divide-gray-100 border-y border-gray-100">
      {rows.map((row) => (
        <div key={row.id}className="grid gap-1 py-3 sm:grid-cols-[11rem_1fr] sm:gap-4">
          <dt className="text-sm font-medium text-gray-600">{row.label}</dt>
          <dd className={`text-sm text-gray-900 [overflow-wrap:anywhere] ${row.pii ? "ph-no-capture" : ""}`}>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm sm:p-8">
      <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function PublicSignupStatusView({
  clubName,
  view,
  statusToken,
}: {
  clubName: string;
  view: StatusView;
  statusToken: string;
}) {
  const banner = bannerFor(view);
  const highlighted = view.manualMethods.find((method) => method.id === view.highlightedMethodId) ?? null;
  const otherMethods = view.manualMethods.filter((method) => method.id !== view.highlightedMethodId);
  const orderedMethods = highlighted ? [highlighted, ...otherMethods] : otherMethods;
  const payment = view.payment;
  const showReceipt = payment !== null && payment.status !== "unpaid";

  // Nothing to pay with once the form is full, or while a payment is being confirmed.
  const showHowToPay =
    view.spotStatus === "pending_payment" &&
    !view.isFull &&
    view.onlinePayment !== "confirming" &&
    (orderedMethods.length > 0 || view.onlinePayment === "available");

  const summary = buildSignupStatusSummaryRows(clubName, view);

  return (
    <div className="mx-auto grid w-full max-w-2xl gap-6 px-4 py-8 sm:py-12">
      <header>
        <p className="text-sm font-medium text-gray-600">{clubName}</p>
        <h1 className="mt-1 text-2xl font-semibold text-gray-900 [overflow-wrap:anywhere]">{view.formTitle}</h1>
      </header>

      <div role="status" className={`rounded-xl border px-4 py-3 text-base font-semibold ${banner.className}`}>
        {banner.title}
      </div>

      {showHowToPay && (
        <Card title="How to pay">
          <div className="grid gap-4">
            {view.onlinePayment === "available" && (
              <PublicSignupPayNow
                statusToken={statusToken}
                amountLabel={view.amountCents !== null ? formatUsdCents(view.amountCents) : null}
              />
            )}
            {orderedMethods.map((method) => (
              <div
                key={method.id}
                className={`rounded-lg border p-4 ${method.id === view.highlightedMethodId ? "border-gray-900" : "border-gray-200"}`}
              >
                <p className="font-semibold text-gray-900">
                  {method.label}
                  {method.id === view.highlightedMethodId && (
                    <span className="ml-2 text-xs font-medium text-gray-600">(your choice)</span>
                  )}
                </p>
                {method.instructions && (
                  <p className="mt-2 whitespace-pre-wrap text-sm text-gray-700">{method.instructions}</p>
                )}
                {method.linkUrl && method.linkUrl.startsWith("https://") && (
                  <a
                    href={method.linkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-3 inline-block rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
                  >
                    Pay with {method.label}
                  </a>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {showReceipt && payment && (
        <Card title="Payment receipt">
          <Rows
            rows={[
              { id: "payment:status", label: "Payment status", value: PAYMENT_STATUS_LABEL[payment.status] },
              ...(payment.amountCents !== null
                ? [{ id: "payment:amount", label: "Amount", value: formatUsdCents(payment.amountCents) }]
                : []),
              ...(payment.amountRefundedCents > 0
                ? [{ id: "payment:refunded", label: "Refunded", value: formatUsdCents(payment.amountRefundedCents) }]
                : []),
              ...(payment.methodLabel ? [{ id: "payment:method", label: "Method", value: payment.methodLabel }] : []),
              { id: "payment:confirmed", label: "Confirmed", value: formatTimestamp(payment.confirmedAt) },
            ]}
          />
        </Card>
      )}

      <Card title="Sign-up details">
        <Rows rows={summary} />
      </Card>

      {view.waivers.length > 0 && (
        <Card title="Waivers">
          <ul className="grid gap-3">
            {view.waivers.map((waiver) => (
              <li key={waiver.waiverId} className="rounded-lg border border-gray-200 p-4 text-sm">
                <p className="font-semibold text-gray-900">
                  {waiver.title}
                  {waiver.versionNumber !== null && (
                    <span className="ml-2 font-normal text-gray-600">Version {waiver.versionNumber}</span>
                  )}
                </p>
                {waiver.signed ? (
                  <div className="mt-2 grid gap-1 text-gray-700">
                    <p className="text-emerald-700">
                      Signed{waiver.matchKind === "email" ? " (matched to an earlier signature from this email)" : ""}
                    </p>
                    {waiver.typedName && <p className="ph-no-capture">Signed by {waiver.typedName}</p>}
                    {waiver.signedForName && <p className="ph-no-capture">Signed for {waiver.signedForName}</p>}
                    <p>{formatTimestamp(waiver.signedAt)}</p>
                  </div>
                ) : (
                  <p className="mt-2 text-amber-800">Not signed yet</p>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

export default PublicSignupStatusView;
