"use client";

import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";

import {
  applicableFields,
  coreEmailField,
  fixedParticipantType,
  formatUsdCents,
  coreNameField,
  SIGNUP_PENDING_PAYMENT_NOTICE,
  SIGNUP_TYPED_NAME_MAX,
  SIGNUP_TYPED_NAME_MIN,
  type PublicSignupField,
  type PublicSignupFormView,
  type SignupFieldErrors,
  type SignupParticipantType,
  type SubmitSignupResponse,
} from "@/lib/signups/public-contracts";

const inputClass =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-base text-gray-900 shadow-sm outline-none focus:border-gray-900 focus:ring-2 focus:ring-gray-900/20";

type AnswerState = Record<string, string | boolean>;
type WaiverState = { agreed: boolean; typedName: string; signedForName: string };
type SubmitError = { code: string; message: string; fieldErrors?: SignupFieldErrors };

function readError(payload: unknown): SubmitError {
  const fallback = { code: "UNKNOWN", message: "We could not submit your sign-up. Please try again." };
  if (!payload || typeof payload !== "object" || !("error" in payload)) return fallback;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== "object") return fallback;
  const { code, message, fieldErrors } = error as { code?: unknown; message?: unknown; fieldErrors?: unknown };
  return {
    code: typeof code === "string" ? code : fallback.code,
    message: typeof message === "string" ? message : fallback.message,
    fieldErrors: fieldErrors && typeof fieldErrors === "object" ? (fieldErrors as SignupFieldErrors) : undefined,
  };
}

const HTML_INPUT_TYPE: Partial<Record<PublicSignupField["type"], string>> = {
  name: "text",
  short_text: "text",
  email: "email",
  phone: "tel",
  date: "date",
  number: "number",
};

const AUTOCOMPLETE: Partial<Record<PublicSignupField["type"], string>> = {
  name: "name",
  email: "email",
  phone: "tel",
};

function Notice({ tone, children }: { tone: "info" | "warn"; children: ReactNode }) {
  const color = tone === "warn"
    ? "border-amber-300 bg-amber-50 text-amber-900"
    : "border-gray-200 bg-gray-50 text-gray-800";
  return <div className={`rounded-lg border px-3 py-2 text-sm ${color}`}>{children}</div>;
}

function FieldInput({
  field,
  id,
  value,
  disabled,
  error,
  onChange,
}: {
  field: PublicSignupField;
  id: string;
  value: string | boolean | undefined;
  disabled: boolean;
  error: string | undefined;
  onChange: (value: string | boolean) => void;
}) {
  const errorId = `${id}-error`;
  const describedBy = error ? errorId : undefined;
  const label = (
    <>
      {field.label}
      {!field.required && <span className="font-normal text-gray-500"> (optional)</span>}
    </>
  );

  if (field.type === "checkbox") {
    return (
      <div className="grid gap-1">
        <label htmlFor={id} className="flex items-start gap-3 text-sm text-gray-900">
          <input
            id={id}
            type="checkbox"
            className="mt-0.5 size-5 shrink-0"
            required={field.required}
            checked={value === true}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            onChange={(event) => onChange(event.target.checked)}
          />
          <span>{label}</span>
        </label>
        {error && <p id={errorId} className="text-sm text-red-700">{error}</p>}
      </div>
    );
  }

  const text = typeof value === "string" ? value : "";
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-gray-800">{label}</label>
      {field.type === "dropdown" ? (
        <select
          id={id}
          className={inputClass}
          required={field.required}
          value={text}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">Select…</option>
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          type={HTML_INPUT_TYPE[field.type] ?? "text"}
          className={`${inputClass} ph-no-capture`}
          required={field.required}
          maxLength={field.type === "name" ? 160 : field.type === "email" ? 320 : field.type === "short_text" ? 500 : undefined}
          autoComplete={AUTOCOMPLETE[field.type] ?? "off"}
          inputMode={field.type === "number" ? "decimal" : undefined}
          step={field.type === "number" ? "any" : undefined}
          value={text}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {error && <p id={errorId} className="text-sm text-red-700">{error}</p>}
    </div>
  );
}

export type PublicSignupFormClientProps = {
  clubName: string;
  form: PublicSignupFormView;
};

export function PublicSignupFormClient({ clubName, form }: PublicSignupFormClientProps) {
  const ids = useId();
  // One idempotency key per page load: a double click or a retry replays the same submission.
  const [submissionId] = useState(() => crypto.randomUUID());
  const fixedType = fixedParticipantType(form.participantMode);
  const [chosenType, setChosenType] = useState<SignupParticipantType | null>(null);
  const [answers, setAnswers] = useState<AnswerState>({});
  const [contactEmail, setContactEmail] = useState("");
  const [priceOptionId, setPriceOptionId] = useState<string | null>(
    form.prices.length === 1 ? form.prices[0].id : null,
  );
  const [paymentMethodId, setPaymentMethodId] = useState<string | null>(
    form.paymentMethods.length === 1 ? form.paymentMethods[0].id : null,
  );
  const [waiverState, setWaiverState] = useState<Record<string, WaiverState>>({});
  const [error, setError] = useState<SubmitError | null>(null);
  const [result, setResult] = useState<SubmitSignupResponse | null>(null);
  const [pending, startTransition] = useTransition();

  const participantType = fixedType ?? chosenType;
  const fields = participantType ? applicableFields(form.fields, participantType) : [];
  const coreEmail = participantType ? coreEmailField(form.fields, participantType) : null;
  const effectiveEmail = coreEmail
    ? (typeof answers[coreEmail.key] === "string" ? (answers[coreEmail.key] as string) : "")
    : contactEmail;
  const paymentUnavailable = form.collectPayment && (form.paymentMethods.length === 0 || form.prices.length === 0);
  const selectedMethod = form.paymentMethods.find((method) => method.id === paymentMethodId) ?? null;

  // A minor's waiver covers the participant named above; the server takes the name from there too.
  const nameField = participantType === "minor" ? coreNameField(fields, participantType) : null;
  const nameAnswer = nameField ? answers[nameField.key] : null;
  const participantName = typeof nameAnswer === "string" ? nameAnswer.trim() : "";
  const showsParticipantName = participantName !== "" || nameField?.required === true;

  const waiverFor = (waiverId: string): WaiverState =>
    waiverState[waiverId] ?? { agreed: false, typedName: "", signedForName: "" };
  const waiversComplete = form.waivers.every((waiver) => {
    const state = waiverFor(waiver.waiverId);
    const name = state.typedName.trim();
    return state.agreed &&
      name.length >= SIGNUP_TYPED_NAME_MIN &&
      name.length <= SIGNUP_TYPED_NAME_MAX &&
      (participantType !== "minor" || participantName !== "" || state.signedForName.trim().length > 0);
  });
  const paymentChosen = !form.collectPayment || (priceOptionId !== null && paymentMethodId !== null);
  const canSubmit = !form.isFull &&
    !paymentUnavailable &&
    participantType !== null &&
    effectiveEmail.trim().length >= 3 &&
    paymentChosen &&
    waiversComplete &&
    !pending;

  if (result) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-8 sm:py-12">
        <section role="status" className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm sm:p-8">
          <p className="text-sm font-medium text-gray-600">{clubName}</p>
          <h1 className="mt-1 text-2xl font-semibold text-gray-900">
            {result.alreadyExisted ? "Sign-up already received" : "Sign-up received"}
          </h1>
          <p className="mt-2 text-sm text-gray-700">
            {result.spotStatus === "confirmed" ? "Your spot is confirmed." : SIGNUP_PENDING_PAYMENT_NOTICE}
          </p>
          {result.paymentAction.kind === "redirect" ? (
            <p className="mt-4 text-sm text-gray-700">Taking you to secure checkout…</p>
          ) : result.statusUrl ? (
            <a
              href={result.statusUrl}
              className="mt-6 inline-block rounded-lg bg-gray-900 px-4 py-3 text-base font-semibold text-white hover:bg-gray-800"
            >
              View your sign-up status
            </a>
          ) : (
            <p className="mt-4 text-sm text-gray-700">Check your email for the link to your sign-up status.</p>
          )}
        </section>
      </div>
    );
  }

  function setAnswer(key: string, value: string | boolean) {
    setAnswers((current) => ({ ...current, [key]: value }));
  }

  function setWaiver(waiverId: string, patch: Partial<WaiverState>) {
    setWaiverState((current) => {
      const previous = current[waiverId] ?? { agreed: false, typedName: "", signedForName: "" };
      return { ...current, [waiverId]: { ...previous, ...patch } };
    });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || !participantType) return;
    const payloadAnswers: Record<string, string | boolean> = {};
    for (const field of fields) {
      const value = answers[field.key];
      if (field.type === "checkbox") payloadAnswers[field.key] = value === true;
      else if (typeof value === "string" && value.trim() !== "") payloadAnswers[field.key] = value;
    }
    const body = {
      formSlug: form.slug,
      submissionId,
      participantType,
      contactEmail: effectiveEmail.trim(),
      answers: payloadAnswers,
      priceOptionId: form.collectPayment ? priceOptionId : null,
      paymentMethodId: form.collectPayment ? paymentMethodId : null,
      inlineWaivers: form.waivers.map((waiver) => {
        const state = waiverFor(waiver.waiverId);
        const forName = participantName || state.signedForName.trim();
        return {
          waiverId: waiver.waiverId,
          waiverVersionId: waiver.versionId,
          contentSha256: waiver.contentSha256,
          typedName: state.typedName.trim(),
          signedForName: forName ? forName : null,
          consentAccepted: true as const,
        };
      }),
    };
    setError(null);
    startTransition(async () => {
      let response: Response;
      try {
        response = await fetch("/api/signups/submit", {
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
      const submitted = payload as SubmitSignupResponse | null;
      if (!submitted?.signupId) {
        setError({ code: "UNKNOWN", message: "Your sign-up may have been recorded. Check your email before trying again." });
        return;
      }
      setResult(submitted);
      if (submitted.paymentAction.kind === "redirect" && submitted.paymentAction.checkoutUrl.startsWith("https://")) {
        window.location.assign(submitted.paymentAction.checkoutUrl);
      } else if (submitted.statusUrl) {
        window.location.assign(submitted.statusUrl);
      }
    });
  }

  const fieldErrors = error?.fieldErrors ?? {};
  const contactId = `${ids}-contact`;

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8 sm:py-12">
      <header>
        <p className="text-sm font-medium text-gray-600">{clubName}</p>
        <h1 className="mt-1 text-2xl font-semibold text-gray-900 [overflow-wrap:anywhere]">{form.title}</h1>
        {form.capacity !== null && (
          <p className="mt-2 inline-block rounded-full border border-gray-300 px-3 py-1 text-xs font-semibold text-gray-800">
            {form.isFull ? "Full" : `${form.spotsLeft} ${form.spotsLeft === 1 ? "spot" : "spots"} left`}
          </p>
        )}
        {form.description && (
          <p className="mt-3 whitespace-pre-wrap text-base leading-relaxed text-gray-700">{form.description}</p>
        )}
      </header>

      {form.isFull ? (
        <div className="mt-6">
          <Notice tone="warn">This form is full and is not taking more sign-ups.</Notice>
        </div>
      ) : null}

      <form className="mt-8 grid gap-6" onSubmit={onSubmit}>
        {fixedType === null && (
          <fieldset className="grid gap-2 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
            <legend className="px-1 text-sm font-semibold text-gray-900">Who is taking part?</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {([
                ["minor", "Youth / Minor"],
                ["adult", "Adult"],
              ] as const).map(([value, label]) => (
                <label
                  key={value}
                  className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-sm ${chosenType === value ? "border-gray-900 bg-gray-50" : "border-gray-300"}`}
                >
                  <input
                    type="radio"
                    name={`${ids}-participant`}
                    value={value}
                    required
                    checked={chosenType === value}
                    disabled={pending}
                    onChange={() => setChosenType(value)}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {participantType && (
          <section className="grid gap-5 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
            <h2 className="text-lg font-semibold text-gray-900">Details</h2>
            {!coreEmail && (
              <div className="grid gap-1.5">
                <label htmlFor={contactId} className="text-sm font-medium text-gray-800">Contact email</label>
                <input
                  id={contactId}
                  type="email"
                  required
                  autoComplete="email"
                  maxLength={320}
                  className={`${inputClass} ph-no-capture`}
                  value={contactEmail}
                  disabled={pending}
                  onChange={(event) => setContactEmail(event.target.value)}
                />
                <p className="text-xs text-gray-600">We send your confirmation and status link here.</p>
              </div>
            )}
            {fields.map((field) => (
              <FieldInput
                key={field.id}
                field={field}
                id={`${ids}-field-${field.key}`}
                value={answers[field.key]}
                disabled={pending}
                error={fieldErrors[field.key]}
                onChange={(value) => setAnswer(field.key, value)}
              />
            ))}
          </section>
        )}

        {form.collectPayment && (
          <section className="grid gap-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
            <h2 className="text-lg font-semibold text-gray-900">Payment</h2>
            {paymentUnavailable ? (
              <Notice tone="warn">Payment is not available for this form right now. Contact the club for help.</Notice>
            ) : (
              <>
                <fieldset className="grid gap-2">
                  <legend className="text-sm font-medium text-gray-800">Price</legend>
                  {form.prices.map((price) => (
                    <label key={price.id} className="flex items-center gap-3 rounded-lg border border-gray-300 px-3 py-2.5 text-sm">
                      <input
                        type="radio"
                        name={`${ids}-price`}
                        required
                        checked={priceOptionId === price.id}
                        disabled={pending}
                        onChange={() => setPriceOptionId(price.id)}
                      />
                      <span className="flex-1">{price.label}</span>
                      <span className="font-semibold">{formatUsdCents(price.amountCents)}</span>
                    </label>
                  ))}
                </fieldset>
                <fieldset className="grid gap-2">
                  <legend className="text-sm font-medium text-gray-800">Payment method</legend>
                  {form.paymentMethods.map((method) => (
                    <label key={method.id} className="grid gap-1 rounded-lg border border-gray-300 px-3 py-2.5 text-sm">
                      <span className="flex items-center gap-3">
                        <input
                          type="radio"
                          name={`${ids}-method`}
                          required
                          checked={paymentMethodId === method.id}
                          disabled={pending}
                          onChange={() => setPaymentMethodId(method.id)}
                        />
                        <span className="font-medium">{method.label}</span>
                      </span>
                      {method.kind === "manual" && method.instructions && (
                        <span className="line-clamp-3 whitespace-pre-wrap pl-8 text-gray-600">{method.instructions}</span>
                      )}
                    </label>
                  ))}
                </fieldset>
                {selectedMethod?.kind === "manual" && <Notice tone="warn">{SIGNUP_PENDING_PAYMENT_NOTICE}</Notice>}
              </>
            )}
          </section>
        )}

        {form.waivers.map((waiver) => {
          const state = waiverFor(waiver.waiverId);
          const base = `${ids}-waiver-${waiver.waiverId}`;
          return (
            <section key={waiver.waiverId} className="grid gap-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
              <div>
                <h2 className="text-lg font-semibold text-gray-900 [overflow-wrap:anywhere]">{waiver.title}</h2>
                <p className="text-sm text-gray-600">Version {waiver.versionNumber}</p>
              </div>
              <div
                tabIndex={0}
                role="region"
                aria-label={`${waiver.title} text`}
                className="max-h-[50vh] overflow-auto rounded-lg border border-gray-200 p-4 text-base leading-relaxed text-gray-900 whitespace-pre-wrap focus:outline-none focus:ring-2 focus:ring-gray-900/30"
              >
                {waiver.body}
              </div>
              <div className="grid gap-1.5">
                <label htmlFor={`${base}-name`} className="text-sm font-medium text-gray-800">Your full legal name</label>
                <input
                  id={`${base}-name`}
                  type="text"
                  required
                  minLength={SIGNUP_TYPED_NAME_MIN}
                  maxLength={SIGNUP_TYPED_NAME_MAX}
                  autoComplete="name"
                  className={`${inputClass} ph-no-capture`}
                  value={state.typedName}
                  disabled={pending}
                  onChange={(event) => setWaiver(waiver.waiverId, { typedName: event.target.value })}
                />
              </div>
              {showsParticipantName ? (
                <p id={`${base}-signing-for`} className="text-sm text-gray-800">
                  Signing for:{" "}
                  {participantName
                    ? <strong className="ph-no-capture font-semibold [overflow-wrap:anywhere]">{participantName}</strong>
                    : "enter the participant's name above"}
                </p>
              ) : (
                <div className="grid gap-1.5">
                  <label htmlFor={`${base}-for`} className="text-sm font-medium text-gray-800">
                    {participantType === "minor" ? "Participant's full name" : "Signing for"}
                    {participantType !== "minor" && <span className="font-normal text-gray-500"> (optional)</span>}
                  </label>
                  <input
                    id={`${base}-for`}
                    type="text"
                    required={participantType === "minor"}
                    maxLength={SIGNUP_TYPED_NAME_MAX}
                    autoComplete="off"
                    className={`${inputClass} ph-no-capture`}
                    value={state.signedForName}
                    disabled={pending}
                    onChange={(event) => setWaiver(waiver.waiverId, { signedForName: event.target.value })}
                  />
                </div>
              )}
              <label htmlFor={`${base}-agree`} className="flex items-start gap-3 text-sm text-gray-900">
                <input
                  id={`${base}-agree`}
                  type="checkbox"
                  aria-describedby={showsParticipantName ? `${base}-signing-for` : undefined}
                  required
                  className="mt-0.5 size-5 shrink-0"
                  checked={state.agreed}
                  disabled={pending}
                  onChange={(event) => setWaiver(waiver.waiverId, { agreed: event.target.checked })}
                />
                <span>I have read this waiver, agree to its terms, and consent to sign electronically.</span>
              </label>
            </section>
          );
        })}

        {error && (
          <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
            <p>{error.message}</p>
            {(error.code === "WAIVER_VERSION_CHANGED" || error.code === "WAIVER_VERSION_NOT_FOUND") && (
              <button
                type="button"
                className="mt-2 rounded-md border border-red-300 px-3 py-1.5 font-medium hover:bg-red-100"
                onClick={() => window.location.reload()}
              >
                Reload page
              </button>
            )}
          </div>
        )}
        <p role="status" className="sr-only">{pending ? "Submitting your sign-up…" : ""}</p>

        <button
          type="submit"
          disabled={!canSubmit}
          className="w-full rounded-lg bg-gray-900 px-4 py-3 text-base font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? "Submitting…" : form.isFull ? "Form full" : "Submit sign-up"}
        </button>
      </form>
    </div>
  );
}

export default PublicSignupFormClient;
