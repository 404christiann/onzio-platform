import {
  getRegistrationEmailClient,
  getRegistrationEmailConfig,
} from "@/lib/email/resend-client";

export type SignupConfirmationEmailInput = {
  signupId: string;
  recipientEmail: string;
  clubName: string;
  formTitle: string;
  /** "Confirmed", or the pending-payment notice. */
  statusLabel: string;
  /** Absolute status page URL; carries the raw status token, so it is never logged. */
  statusUrl: string;
  paymentMethod?: { label: string; instructions: string | null; linkUrl: string | null } | null;
};

export type SignupEmailStatus =
  | { status: "sent"; messageId: string }
  | { status: "skipped"; reason: string }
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

export function buildSignupConfirmationEmail(input: SignupConfirmationEmailInput): {
  subject: string;
  text: string;
  html: string;
} {
  const method = input.paymentMethod ?? null;
  const methodLink = safeHttpsUrl(method?.linkUrl);
  const subject = `${input.clubName}: sign-up received for "${input.formTitle}"`;

  const text = [
    `Thanks for signing up with ${input.clubName}.`,
    "",
    `Form: ${input.formTitle}`,
    `Status: ${input.statusLabel}`,
    ...(method
      ? [
          "",
          `Payment method: ${method.label}`,
          ...(method.instructions ? [method.instructions] : []),
          ...(methodLink ? [`Pay here: ${methodLink}`] : []),
        ]
      : []),
    "",
    `View your sign-up status: ${input.statusUrl}`,
    "",
    "This link is personal to you. Keep it to check your status later.",
  ].join("\n");

  const methodHtml = method
    ? `<p style="margin:0 0 12px"><strong>Payment method:</strong> ${escapeHtml(method.label)}</p>` +
      (method.instructions
        ? `<p style="margin:0 0 12px;white-space:pre-wrap">${escapeHtml(method.instructions)}</p>`
        : "") +
      (methodLink
        ? `<p style="margin:0 0 12px"><a href="${escapeHtml(methodLink)}">Pay with ${escapeHtml(method.label)}</a></p>`
        : "")
    : "";

  const html =
    `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#18181b;max-width:600px;margin:0 auto">` +
    `<h1 style="font-size:24px;line-height:1.25;margin:0 0 20px">Sign-up received</h1>` +
    `<p>Thanks for signing up with <strong>${escapeHtml(input.clubName)}</strong>.</p>` +
    `<p style="margin:0 0 12px"><strong>Form:</strong> ${escapeHtml(input.formTitle)}<br>` +
    `<strong>Status:</strong> ${escapeHtml(input.statusLabel)}</p>` +
    methodHtml +
    `<p style="margin:24px 0"><a href="${escapeHtml(input.statusUrl)}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px">View sign-up status</a></p>` +
    `<p style="font-size:13px;color:#52525b">This link is personal to you. Keep it to check your status later.</p>` +
    `</div>`;

  return { subject, text, html };
}

/** Never throws: a committed signup must not depend on email delivery. */
export async function sendSignupConfirmationEmail(
  input: SignupConfirmationEmailInput,
): Promise<SignupEmailStatus> {
  const config = getRegistrationEmailConfig();
  if (!config) return { status: "skipped", reason: "Resend is not configured." };

  try {
    const client = getRegistrationEmailClient(config.apiKey);
    const result = await client.emails.send(
      {
        from: config.from,
        to: input.recipientEmail,
        ...buildSignupConfirmationEmail(input),
      },
      { idempotencyKey: `signup-confirmation:${input.signupId}` },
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
