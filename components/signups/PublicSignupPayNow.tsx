"use client";

import { useState, useTransition } from "react";

import type { StartSignupCheckoutResponse } from "@/lib/signups/public-contracts";

const FALLBACK_ERROR = "Online payment could not open. Please try again.";

function errorMessage(payload: unknown): string {
  const message = (payload as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === "string" ? message : FALLBACK_ERROR;
}

/** Opens checkout again for an unpaid sign-up. The server decides whether payment is still due. */
export function PublicSignupPayNow({ statusToken, amountLabel }: { statusToken: string; amountLabel: string | null }) {
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function payNow() {
    setMessage(null);
    startTransition(async () => {
      try {
        const response = await fetch("/api/signups/checkout", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ statusToken }),
        });
        const payload: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          setMessage({ tone: "error", text: errorMessage(payload) });
          return;
        }
        const result = payload as StartSignupCheckoutResponse | null;
        if (result?.kind === "redirect" && result.checkoutUrl.startsWith("https://")) {
          window.location.assign(result.checkoutUrl);
        } else if (result?.kind === "processing") {
          setMessage({ tone: "info", text: "Your payment is already being confirmed. Reload this page in a minute." });
        } else {
          setMessage({ tone: "error", text: FALLBACK_ERROR });
        }
      } catch {
        setMessage({ tone: "error", text: "Could not reach the server. Check your connection and try again." });
      }
    });
  }

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={payNow}
        disabled={pending}
        className="w-full rounded-lg bg-gray-900 px-4 py-3 text-base font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {pending ? "Opening checkout…" : amountLabel ? `Pay ${amountLabel} now` : "Pay now"}
      </button>
      {message?.tone === "error" && (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{message.text}</p>
      )}
      {/* Always mounted, so screen readers announce what changes inside it. */}
      <div role="status">
        {pending && <span className="sr-only">Opening checkout…</span>}
        {message?.tone === "info" && (
          <p className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-sm text-sky-900">{message.text}</p>
        )}
      </div>
    </div>
  );
}
