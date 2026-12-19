import {
  getRegistrationEmailClient,
  getRegistrationEmailConfig,
} from "@/lib/email/resend-client";
import type { WaiverEmailStatus } from "@/lib/waiver-contracts";

export type WaiverRequestEmailInput = {
  requestId: string;
  recipientEmail: string;
  clubName: string;
  waiverTitle: string;
  expiresAt: string;
  signingUrl: string;
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    '"': "&quot;",
  })[character]!);
}

function formatExpiry(expiresAt: string): string {
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return expiresAt;
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function buildWaiverRequestEmail(input: WaiverRequestEmailInput): {
  subject: string;
  text: string;
  html: string;
} {
  const expiry = formatExpiry(input.expiresAt);
  const subject = `${input.clubName}: please sign "${input.waiverTitle}"`;
  const text = [
    `${input.clubName} has asked you to review and sign a waiver.`,
    "",
    `Waiver: ${input.waiverTitle}`,
    `Link expires: ${expiry}`,
    "",
    `Review and sign: ${input.signingUrl}`,
    "",
    "This link is personal to you. If you were not expecting it, you can ignore this email.",
  ].join("\n");
  const html =
    `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#18181b;max-width:600px;margin:0 auto">` +
    `<h1 style="font-size:24px;line-height:1.25;margin:0 0 20px">Please sign a waiver</h1>` +
    `<p><strong>${escapeHtml(input.clubName)}</strong> has asked you to review and sign a waiver.</p>` +
    `<p style="margin:0 0 12px"><strong>Waiver:</strong> ${escapeHtml(input.waiverTitle)}<br>` +
    `<strong>Link expires:</strong> ${escapeHtml(expiry)}</p>` +
    `<p style="margin:24px 0"><a href="${escapeHtml(input.signingUrl)}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px">Review and sign</a></p>` +
    `<p style="font-size:13px;color:#52525b">This link is personal to you. If you were not expecting it, you can ignore this email.</p>` +
    `</div>`;
  return { subject, text, html };
}

/** Never throws: link creation must not depend on email delivery. */
export async function sendWaiverRequestEmail(
  input: WaiverRequestEmailInput,
): Promise<WaiverEmailStatus> {
  const config = getRegistrationEmailConfig();
  if (!config) return { status: "skipped", reason: "Resend is not configured." };

  try {
    const client = getRegistrationEmailClient(config.apiKey);
    const result = await client.emails.send(
      {
        from: config.from,
        to: input.recipientEmail,
        ...buildWaiverRequestEmail(input),
      },
      { idempotencyKey: `waiver-request:${input.requestId}` },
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
