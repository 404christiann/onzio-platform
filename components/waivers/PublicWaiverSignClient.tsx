"use client";

import { useId, useRef, useState, useTransition, type FormEvent, type PointerEvent, type ReactNode } from "react";

import type { PublicWaiverReadyView, PublicWaiverReceipt, SignWaiverResult } from "@/lib/waiver-contracts";

const inputClass =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-base text-gray-900 shadow-sm outline-none focus:border-gray-900 focus:ring-2 focus:ring-gray-900/20";

function formatTimestamp(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

// ---- Receipt ----------------------------------------------------------------------------------

export function PublicWaiverReceiptView({ clubName, receipt }: { clubName: string; receipt: PublicWaiverReceipt }) {
  const rows: Array<{ label: string; value: ReactNode; mono?: boolean; pii?: boolean }> = [
    { label: "Signature ID", value: receipt.signatureId, mono: true },
    { label: "Club", value: clubName },
    { label: "Waiver", value: `${receipt.waiverTitle} (Version ${receipt.versionNumber})` },
    { label: "Content SHA-256", value: receipt.contentSha256, mono: true },
    { label: "Signer name", value: receipt.typedName, pii: true },
    { label: "Signer email", value: receipt.signerEmail, pii: true },
    { label: "Signed for", value: receipt.signedForName ?? "—", pii: true },
    {
      label: "Timestamp",
      value: (
        <>
          {formatTimestamp(receipt.signedAt)}
          <br />
          <time dateTime={receipt.signedAt} className="font-mono text-xs text-gray-600">{receipt.signedAt}</time>
        </>
      ),
    },
  ];

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8 sm:py-12">
      <section aria-labelledby="waiver-receipt-heading" className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm sm:p-8">
        <p className="text-sm font-medium text-emerald-700">Signed</p>
        <h1 id="waiver-receipt-heading" className="mt-1 text-2xl font-semibold text-gray-900">Signed waiver receipt</h1>
        <p className="mt-2 text-sm text-gray-600">
          Keep this receipt for your records. The fingerprint below identifies the exact waiver text you signed.
        </p>
        <dl className="mt-6 divide-y divide-gray-100 border-y border-gray-100">
          {rows.map((row) => (
            <div key={row.label} className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr] sm:gap-4">
              <dt className="text-sm font-medium text-gray-600">{row.label}</dt>
              <dd
                className={`text-sm text-gray-900 ${row.mono ? "font-mono break-all" : "[overflow-wrap:anywhere]"} ${row.pii ? "ph-no-capture" : ""}`}
              >
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
        <button
          type="button"
          className="mt-6 w-full rounded-lg bg-gray-900 px-4 py-3 text-base font-semibold text-white hover:bg-gray-800 sm:w-auto print:hidden"
          onClick={() => window.print()}
        >
          Print / save receipt
        </button>
      </section>
    </div>
  );
}

// ---- Optional drawn signature (visual aid only, never submitted) ------------------------------

const PAD_WIDTH = 900;
const PAD_HEIGHT = 240;

function SignaturePad({ id }: { id: string }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const [hasInk, setHasInk] = useState(false);

  const setCanvas = (node: HTMLCanvasElement | null) => {
    canvas.current = node;
    const context = node?.getContext("2d");
    if (!context) return;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = 4;
    context.strokeStyle = "#111827";
  };

  function point(event: PointerEvent<HTMLCanvasElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left) * (PAD_WIDTH / bounds.width),
      y: (event.clientY - bounds.top) * (PAD_HEIGHT / bounds.height),
    };
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    const context = event.currentTarget.getContext("2d");
    if (!context) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const next = point(event);
    context.beginPath();
    context.moveTo(next.x, next.y);
    drawing.current = true;
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    const context = event.currentTarget.getContext("2d");
    if (!context) return;
    const next = point(event);
    context.lineTo(next.x, next.y);
    context.stroke();
    if (!hasInk) setHasInk(true);
  }

  function finish(event: PointerEvent<HTMLCanvasElement>) {
    drawing.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function clear() {
    canvas.current?.getContext("2d")?.clearRect(0, 0, PAD_WIDTH, PAD_HEIGHT);
    setHasInk(false);
  }

  return (
    <div className="grid gap-2">
      <canvas
        ref={setCanvas}
        id={id}
        width={PAD_WIDTH}
        height={PAD_HEIGHT}
        role="img"
        aria-label="Optional drawn signature"
        className="h-32 w-full touch-none rounded-lg border border-dashed border-gray-400 bg-white sm:h-40"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
      />
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-gray-600">Your typed name is your legal signature; drawing is optional.</p>
        <button
          type="button"
          className="rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
          disabled={!hasInk}
          onClick={clear}
        >
          Clear
        </button>
      </div>
    </div>
  );
}

// ---- Signing form -----------------------------------------------------------------------------

type SignError = { code: string; message: string };

function readError(payload: unknown): SignError {
  const fallback = { code: "UNKNOWN", message: "We could not record your signature. Please try again." };
  if (!payload || typeof payload !== "object" || !("error" in payload)) return fallback;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== "object") return fallback;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return {
    code: typeof code === "string" ? code : fallback.code,
    message: typeof message === "string" ? message : fallback.message,
  };
}

export type PublicWaiverSignClientProps = {
  clubName: string;
  token: string;
  view: PublicWaiverReadyView;
};

export function PublicWaiverSignClient({ clubName, token, view }: PublicWaiverSignClientProps) {
  const ids = useId();
  const emailId = `${ids}-email`;
  const nameId = `${ids}-name`;
  const forId = `${ids}-for`;
  const forHelpId = `${ids}-for-help`;
  const padId = `${ids}-pad`;
  const consentId = `${ids}-consent`;
  const bodyLabelId = `${ids}-body-label`;

  const [signerEmail, setSignerEmail] = useState(view.request.recipientEmail);
  const [typedName, setTypedName] = useState("");
  const [signedForName, setSignedForName] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<SignError | null>(null);
  const [receipt, setReceipt] = useState<PublicWaiverReceipt | null>(null);
  const [pending, startTransition] = useTransition();

  if (receipt) return <PublicWaiverReceiptView clubName={clubName} receipt={receipt} />;

  const trimmedName = typedName.trim();
  const nameValid = trimmedName.length >= 2 && trimmedName.length <= 160;
  const emailValid = signerEmail.trim().length >= 3 && signerEmail.includes("@");
  const canSubmit = consent && nameValid && emailValid && !pending;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    const forName = signedForName.trim();
    const body = {
      token,
      waiverId: view.waiver.id,
      waiverVersionId: view.version.id,
      expectedContentSha256: view.version.contentSha256,
      signerEmail: signerEmail.trim(),
      typedName: trimmedName,
      signedForName: forName ? forName : null,
      consentAccepted: true as const,
    };
    setError(null);
    startTransition(async () => {
      let response: Response;
      try {
        response = await fetch("/api/waivers/sign", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      } catch {
        setError({ code: "NETWORK_ERROR", message: "Could not reach the server. Check your connection and try again." });
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(readError(payload));
        return;
      }
      const result = payload as SignWaiverResult | null;
      if (!result?.receipt) {
        setError({ code: "UNKNOWN", message: "Your signature may have been recorded, but no receipt was returned. Reload this page to check." });
        return;
      }
      setReceipt(result.receipt);
    });
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8 sm:py-12">
      <header>
        <p className="text-sm font-medium text-gray-600">{clubName}</p>
        <h1 className="mt-1 text-2xl font-semibold text-gray-900 [overflow-wrap:anywhere]">{view.waiver.title}</h1>
        <p className="mt-1 text-sm text-gray-600">Version {view.version.versionNumber}</p>
      </header>

      <section className="mt-6">
        <h2 id={bodyLabelId} className="sr-only">Waiver text</h2>
        <div
          tabIndex={0}
          role="region"
          aria-label="Waiver text"
          className="max-h-[60vh] overflow-auto rounded-xl border border-gray-200 bg-white p-4 text-base leading-relaxed text-gray-900 whitespace-pre-wrap shadow-sm focus:outline-none focus:ring-2 focus:ring-gray-900/30 sm:p-6"
        >
          {view.version.body}
        </div>
        <p className="mt-2 text-xs text-gray-600">
          Verification digest (SHA-256): <span className="font-mono break-all">{view.version.contentSha256}</span>
        </p>
      </section>

      <form className="mt-8 grid gap-5 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6" onSubmit={onSubmit}>
        <h2 className="text-lg font-semibold text-gray-900">Sign this waiver</h2>

        <div className="grid gap-1.5">
          <label htmlFor={emailId} className="text-sm font-medium text-gray-800">Your email</label>
          <input
            id={emailId}
            type="email"
            required
            autoComplete="email"
            maxLength={320}
            className={`${inputClass} ph-no-capture`}
            value={signerEmail}
            disabled={pending}
            onChange={(event) => setSignerEmail(event.target.value)}
          />
        </div>

        <div className="grid gap-1.5">
          <label htmlFor={nameId} className="text-sm font-medium text-gray-800">Your full legal name</label>
          <input
            id={nameId}
            type="text"
            required
            minLength={2}
            maxLength={160}
            autoComplete="name"
            className={`${inputClass} ph-no-capture`}
            value={typedName}
            disabled={pending}
            onChange={(event) => setTypedName(event.target.value)}
          />
        </div>

        <div className="grid gap-1.5">
          <label htmlFor={forId} className="text-sm font-medium text-gray-800">
            Signing for (child or participant full name) <span className="font-normal text-gray-500">(optional)</span>
          </label>
          <input
            id={forId}
            type="text"
            maxLength={160}
            autoComplete="off"
            aria-describedby={forHelpId}
            className={`${inputClass} ph-no-capture`}
            value={signedForName}
            disabled={pending}
            onChange={(event) => setSignedForName(event.target.value)}
          />
          <p id={forHelpId} className="text-xs text-gray-600">
            Identifies who this waiver covers. Leave blank if you are signing for yourself.
          </p>
        </div>

        <div className="grid gap-1.5">
          <p className="text-sm font-medium text-gray-800">
            Draw your signature <span className="font-normal text-gray-500">(optional)</span>
          </p>
          <SignaturePad id={padId} />
        </div>

        <label htmlFor={consentId} className="flex items-start gap-3 text-sm text-gray-900">
          <input
            id={consentId}
            type="checkbox"
            required
            className="mt-0.5 size-5 shrink-0"
            checked={consent}
            disabled={pending}
            onChange={(event) => setConsent(event.target.checked)}
          />
          <span>I have read this waiver, agree to its terms, and consent to sign electronically.</span>
        </label>

        {error && (
          <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
            <p>{error.message}</p>
            {error.code === "WAIVER_CONTENT_HASH_MISMATCH" && (
              <p className="mt-1">The waiver text was updated after this page loaded. Reload the page and review the new text before signing.</p>
            )}
          </div>
        )}
        <p role="status" className="sr-only">{pending ? "Submitting your signature…" : ""}</p>

        <button
          type="submit"
          disabled={!canSubmit}
          className="w-full rounded-lg bg-gray-900 px-4 py-3 text-base font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? "Signing…" : "Sign waiver"}
        </button>
      </form>
    </div>
  );
}

export default PublicWaiverSignClient;
