import {
  getRegistrationEmailClient,
  getRegistrationEmailConfig,
} from "@/lib/email/resend-client";

// A payment reminder for one unpaid sign-up, sent by club staff from the sign-ups list. It names
// the club, the form, the price and amount due, and how to pay: each manual way to pay the form offers,
// and the confirmation email's link for online payment. It never carries a status link: only the hash
// of the status token is stored, so there is no link to send, and none is ever made up.

export type SignupPaymentReminderMethod = {
  label: string;
  instructions: string | null;
  linkUrl: string | null;
};

export type SignupPaymentReminderEmailInput = {
  signupId: string;
  /** Distinguishes reminders for the same sign-up, so each one is its own delivery. */
  reminderId: string;
  recipientEmail: string;
  clubName: string;
  formTitle: string;
  priceLabel: string | null;
  amountCents: number;
  methods: readonly SignupPaymentReminderMethod[];
  /** The form takes online payment, which opens from the sign-up's own page. */
  paysOnline: boolean;
};

const PAY_ONLINE = "To pay online, open the link in your sign-up confirmation email.";

export type SignupPaymentReminderEmailStatus =
  | { status: "sent"; messageId: string }
  | { status: "skipped"; reason: "RESEND_API_KEY_MISSING" }
  | { status: "failed"; error: string };

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    '"': "&quot;",
  })[character]!);
}

function safeHttpsUrl(value: string | null | undefined): string | null {
  return value && value.startsWith("https://") ? value : null;
}

export function formatReminderAmount(amountCents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amountCents / 100);
}

export function buildSignupPaymentReminderEmail(input: SignupPaymentReminderEmailInput): {
  subject: string;
  text: string;
  html: string;
} {
  const amount = formatReminderAmount(input.amountCents);
  const subject = `${input.clubName}: payment reminder for "${input.formTitle}"`;
  const methods = input.methods.map((method) => ({ ...method, linkUrl: safeHttpsUrl(method.linkUrl) }));

  const text = [
    `This is a reminder from ${input.clubName} that a payment is still due for your sign-up.`,
    "",
    `Form: ${input.formTitle}`,
    ...(input.priceLabel ? [`Price: ${input.priceLabel}`] : []),
    `Amount due: ${amount}`,
    "",
    ...(input.paysOnline ? [PAY_ONLINE, ...(methods.length > 0 ? [""] : [])] : []),
    ...(methods.length > 0
      ? [
          "How to pay:",
          ...methods.flatMap((method) => [
            `- ${method.label}`,
            ...(method.instructions ? [`  ${method.instructions}`] : []),
            ...(method.linkUrl ? [`  Pay here: ${method.linkUrl}`] : []),
          ]),
        ]
      : input.paysOnline ? [] : [`Contact ${input.clubName} to arrange payment.`]),
    "",
    "If you have already paid, you can ignore this email.",
  ].join("\n");

  const methodsHtml = methods.length > 0
    ? `<h2 style="font-size:16px;margin:24px 0 8px">How to pay</h2><ul style="padding-left:20px;margin:0">` +
      methods
        .map(
          (method) =>
            `<li style="margin:0 0 12px"><strong>${escapeHtml(method.label)}</strong>` +
            (method.instructions
              ? `<br><span style="white-space:pre-line">${escapeHtml(method.instructions)}</span>`
              : "") +
            (method.linkUrl ? `<br><a href="${escapeHtml(method.linkUrl)}">Pay here</a>` : "") +
            `</li>`,
        )
        .join("") +
      `</ul>`
    : input.paysOnline ? "" : `<p>Contact <strong>${escapeHtml(input.clubName)}</strong> to arrange payment.</p>`;

  const html =
    `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#18181b;max-width:600px;margin:0 auto">` +
    `<h1 style="font-size:24px;line-height:1.25;margin:0 0 20px">Payment reminder</h1>` +
    `<p>This is a reminder from <strong>${escapeHtml(input.clubName)}</strong> that a payment is still due for your sign-up.</p>` +
    `<p style="margin:0 0 12px"><strong>Form:</strong> ${escapeHtml(input.formTitle)}<br>` +
    (input.priceLabel ? `<strong>Price:</strong> ${escapeHtml(input.priceLabel)}<br>` : "") +
    `<strong>Amount due:</strong> ${escapeHtml(amount)}</p>` +
    (input.paysOnline ? `<p>${PAY_ONLINE}</p>` : "") +
    methodsHtml +
    `<p style="font-size:13px;color:#52525b;margin-top:24px">If you have already paid, you can ignore this email.</p>` +
    `</div>`;
  return { subject, text, html };
}

/** Never throws: the reminder button reports the delivery status instead. */
export async function sendSignupPaymentReminderEmail(
  input: SignupPaymentReminderEmailInput,
): Promise<SignupPaymentReminderEmailStatus> {
  const config = getRegistrationEmailConfig();
  if (!config) return { status: "skipped", reason: "RESEND_API_KEY_MISSING" };

  try {
    const client = getRegistrationEmailClient(config.apiKey);
    const result = await client.emails.send(
      {
        from: config.from,
        to: input.recipientEmail,
        ...buildSignupPaymentReminderEmail(input),
      },
      { idempotencyKey: `signup-payment-reminder:${input.signupId}:${input.reminderId}` },
    );
    if (result.error) return { status: "failed", error: result.error.message };
    if (!result.data?.id) return { status: "failed", error: "Resend returned no message ID." };
    return { status: "sent", messageId: result.data.id };
  } catch (error) {
    return {
      status: "failed",
      error: error instanceof Error ? error.message : "Email delivery failed.",
    };
  }
}
