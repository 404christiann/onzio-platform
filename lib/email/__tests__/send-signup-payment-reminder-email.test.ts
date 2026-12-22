import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: mocks.send };
  },
}));

import {
  buildSignupPaymentReminderEmail,
  sendSignupPaymentReminderEmail,
  type SignupPaymentReminderEmailInput,
} from "@/lib/email/send-signup-payment-reminder-email";

const SIGNUP_ID = "11111111-1111-4111-8111-111111111111";
const REMINDER_ID = "44444444-4444-4444-8444-444444444444";

function input(overrides: Partial<SignupPaymentReminderEmailInput> = {}): SignupPaymentReminderEmailInput {
  return {
    signupId: SIGNUP_ID,
    reminderId: REMINDER_ID,
    recipientEmail: "parent@example.com",
    clubName: "Alpha <FC> & Friends",
    formTitle: 'Fall "Rec" league',
    priceLabel: "Season",
    amountCents: 12550,
    methods: [
      { label: "Zelle", instructions: "Send to pay@example.com\nMemo: player name", linkUrl: null },
      { label: "Pay link", instructions: null, linkUrl: "https://pay.example.com/alpha" },
      { label: "<script>", instructions: "<b>bold</b>", linkUrl: "javascript:alert(1)" },
    ],
    paysOnline: false,
    ...overrides,
  };
}

const ENV = { ...process.env };

beforeEach(() => {
  mocks.send.mockReset();
  process.env.RESEND_API_KEY = "test-resend-key";
  process.env.REGISTRATION_EMAIL_FROM = "Onzio <test@onzio.app>";
});

afterEach(() => {
  process.env = { ...ENV };
});

describe("buildSignupPaymentReminderEmail", () => {
  it("names the club, form, price and formatted amount due", () => {
    const email = buildSignupPaymentReminderEmail(input());
    expect(email.subject).toBe('Alpha <FC> & Friends: payment reminder for "Fall "Rec" league"');
    expect(email.text).toContain("Form: Fall \"Rec\" league");
    expect(email.text).toContain("Price: Season");
    expect(email.text).toContain("Amount due: $125.50");
    expect(email.html).toContain("<strong>Amount due:</strong> $125.50");
  });

  it("lists every manual way to pay with its instructions and only https links", () => {
    const email = buildSignupPaymentReminderEmail(input());
    expect(email.text).toContain("- Zelle\n  Send to pay@example.com\nMemo: player name");
    expect(email.text).toContain("- Pay link\n  Pay here: https://pay.example.com/alpha");
    expect(email.html).toContain('<a href="https://pay.example.com/alpha">Pay here</a>');
    expect(email.text).not.toContain("javascript:");
    expect(email.html).not.toContain("javascript:");
  });

  it("escapes every value in the HTML", () => {
    const { html } = buildSignupPaymentReminderEmail(input());
    expect(html).toContain("Alpha &lt;FC&gt; &amp; Friends");
    expect(html).toContain("Fall &quot;Rec&quot; league");
    expect(html).toContain("<strong>&lt;script&gt;</strong>");
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>bold</b>");
  });

  it("asks families to contact the club when no manual way to pay is set up", () => {
    const email = buildSignupPaymentReminderEmail(input({ methods: [], priceLabel: null }));
    expect(email.text).toContain("Contact Alpha <FC> & Friends to arrange payment.");
    expect(email.text).not.toContain("Price:");
  });

  it("points families to their confirmation email when the form takes online payment", () => {
    const line = "To pay online, open the link in your sign-up confirmation email.";
    const cardOnly = buildSignupPaymentReminderEmail(input({ methods: [], paysOnline: true }));
    expect(cardOnly.text).toContain(line);
    expect(cardOnly.html).toContain(line);
    expect(cardOnly.text).not.toContain("to arrange payment");
    const both = buildSignupPaymentReminderEmail(input({ paysOnline: true }));
    expect(both.text).toContain(line);
    expect(both.text).toContain("- Zelle");
    expect(buildSignupPaymentReminderEmail(input()).text).not.toContain(line);
  });

  it("never carries a status link or token", () => {
    const email = buildSignupPaymentReminderEmail(input({ paysOnline: true }));
    const all = `${email.subject}\n${email.text}\n${email.html}`;
    expect(all).not.toMatch(/status|token|\/signups\//i);
    expect(all).not.toContain(SIGNUP_ID);
    expect(all).not.toContain(REMINDER_ID);
  });
});

describe("sendSignupPaymentReminderEmail", () => {
  it("skips gracefully when RESEND_API_KEY is unset", async () => {
    delete process.env.RESEND_API_KEY;
    expect(await sendSignupPaymentReminderEmail(input())).toEqual({ status: "skipped", reason: "RESEND_API_KEY_MISSING" });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("sends once per reminder with an idempotency key", async () => {
    mocks.send.mockResolvedValue({ data: { id: "msg_1" }, error: null });
    expect(await sendSignupPaymentReminderEmail(input())).toEqual({ status: "sent", messageId: "msg_1" });
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({ from: "Onzio <test@onzio.app>", to: "parent@example.com" }),
      { idempotencyKey: `signup-payment-reminder:${SIGNUP_ID}:${REMINDER_ID}` },
    );
  });

  it("reports delivery failures without throwing", async () => {
    mocks.send.mockResolvedValue({ data: null, error: { message: "rate limited" } });
    expect(await sendSignupPaymentReminderEmail(input())).toEqual({ status: "failed", error: "rate limited" });
    mocks.send.mockRejectedValue(new Error("network"));
    expect(await sendSignupPaymentReminderEmail(input())).toEqual({ status: "failed", error: "network" });
  });
});
