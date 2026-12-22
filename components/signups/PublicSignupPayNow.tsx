"use client";

import { useState, useTransition } from "react";

import type { StartSignupCheckoutResponse } from "@/lib/signups/public-contracts";

const FALLBACK_ERROR = "Online payment could not open. You have not been charged. Please try again.";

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
    <div className="grid gap-3">
      <button
        type="button"
        onClick={payNow}
        disabled={pending}
        className="w-full rounded-lg bg-gray-900 px-4 py-3 text-base font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {pending ? "Opening checkout…" : amountLabel ? `Pay ${amountLabel} now` : "Pay now"}
      </button>
      {message && (
        <p
          role={message.tone === "error" ? "alert" : "status"}
          className={`rounded-lg border px-3 py-2 text-sm ${message.tone === "error" ? "border-red-300 bg-red-50 text-red-800" : "border-sky-300 bg-sky-50 text-sky-900"}`}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
