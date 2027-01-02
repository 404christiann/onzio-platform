"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";

import { AdminPanel } from "@/components/admin/AdminPage";
import { ADMIN_INPUT_CLASS } from "@/components/admin/form-styles";
import { AdminDialog } from "@/components/admin/ui/AdminDialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { AdminSelect, AdminSelectOption } from "@/components/admin/AdminSelect";
import { formatCents } from "@/lib/signups/forms-schema";
import {
  CANCELLED_FILTERS,
  CANCELLED_FILTER_LABELS,
  PAYMENT_STATUS_FILTERS,
  PAYMENT_STATUS_FILTER_LABELS,
  SIGNUP_LIST_LIMITS,
  SPOT_FILTERS,
  SPOT_FILTER_LABELS,
  WAIVER_STATUS_FILTERS,
  WAIVER_STATUS_FILTER_LABELS,
  signupListQueryString,
  type SignupListFilters,
  type SignupListPage,
  type SignupListRow,
  type SignupResponseDetail,
} from "@/lib/signups/responses-schema";
import { cn } from "@/lib/utils";

import { InlineNotice } from "../forms/builder-ui";
import { signupsRequest } from "../forms/signups-request";
import {
  SignupDetailPanel,
  SpotPaymentBadges,
  WaiverBadges,
  formatDateTime,
  participantLabel,
} from "./SignupDetailPanel";

// SIGNUPS P7: the club's sign-ups. Filters and pages are the URL (the server page loads each one),
// so a filter change is a navigation, not an effect. A row opens the sign-up in a drawer, loaded
// on click from /api/admin/signups/responses/[id].

export type SignupFormOption = { id: string; title: string };

type Drawer =
  | { status: "loading"; signupId: string }
  | { status: "ready"; signupId: string; detail: SignupResponseDetail }
  | { status: "error"; signupId: string; message: string };

export function SignupsResponsesView({
  page,
  filters,
  forms,
  canEdit,
  timeZone,
}: {
  page: SignupListPage;
  filters: SignupListFilters;
  forms: readonly SignupFormOption[];
  canEdit: boolean;
  timeZone: string;
}) {
  const router = useRouter();
  const pathname = usePathname() ?? "/admin/signups/responses";
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState(filters.q);
  const [drawer, setDrawer] = useState<Drawer | null>(null);

  function navigate(next: Partial<SignupListFilters>) {
    const merged = { ...filters, page: 1, ...next };
    const query = signupListQueryString(merged);
    startTransition(() => router.push(query ? `${pathname}?${query}` : pathname));
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    navigate({ q: search.trim() });
  }

  async function openSignup(signupId: string) {
    setDrawer({ status: "loading", signupId });
    const result = await signupsRequest<SignupResponseDetail>(`/api/admin/signups/responses/${signupId}` as const);
    setDrawer((current) => {
      if (current?.signupId !== signupId) return current;
      return result.ok
        ? { status: "ready", signupId, detail: result.data }
        : { status: "error", signupId, message: result.message };
    });
  }

  const exportQuery = signupListQueryString(filters, { withPage: false });
  const exportHref = `/api/admin/signups/responses/export${exportQuery ? `?${exportQuery}` : ""}`;
  const firstShown = page.totalCount === 0 ? 0 : (page.page - 1) * page.pageSize + 1;
  const lastShown = Math.min(page.page * page.pageSize, page.totalCount);

  return (
    <div className="flex flex-col gap-4" data-signups-responses="">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-body text-base font-semibold text-foreground">Sign-ups</h2>
        <a href={exportHref} className={buttonVariants({ variant: "outline", className: "min-h-11" })} download>
          Export CSV
        </a>
      </div>

      <AdminPanel>
        <div className="flex flex-col gap-3">
          <form role="search" className="flex gap-2" onSubmit={submitSearch}>
            <input
              className={ADMIN_INPUT_CLASS}
              type="search"
              aria-label="Search sign-ups"
              placeholder="Search by email, participant, or exact signer name"
              value={search}
              maxLength={SIGNUP_LIST_LIMITS.search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Button type="submit" className="min-h-11" disabled={pending}>Search</Button>
          </form>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <AdminSelect className="text-sm" aria-label="Form" value={filters.formId ?? ""} onChange={(event) => navigate({ formId: event.target.value || null })}>
              <AdminSelectOption value="">All forms</AdminSelectOption>
              {forms.map((form) => <AdminSelectOption key={form.id} value={form.id}>{form.title}</AdminSelectOption>)}
            </AdminSelect>
            <AdminSelect
              className="text-sm"
              aria-label="Payment status"
              value={filters.paymentStatus}
              onChange={(event) => navigate({ paymentStatus: event.target.value as SignupListFilters["paymentStatus"] })}
            >
              {PAYMENT_STATUS_FILTERS.map((value) => (
                <AdminSelectOption key={value} value={value}>{PAYMENT_STATUS_FILTER_LABELS[value]}</AdminSelectOption>
              ))}
            </AdminSelect>
            <AdminSelect
              className="text-sm"
              aria-label="Waiver status"
              value={filters.waiverStatus}
              onChange={(event) => navigate({ waiverStatus: event.target.value as SignupListFilters["waiverStatus"] })}
            >
              {WAIVER_STATUS_FILTERS.map((value) => (
                <AdminSelectOption key={value} value={value}>{WAIVER_STATUS_FILTER_LABELS[value]}</AdminSelectOption>
              ))}
            </AdminSelect>
            <AdminSelect
              className="text-sm"
              aria-label="Spot status"
              value={filters.spotConfirmed}
              onChange={(event) => navigate({ spotConfirmed: event.target.value as SignupListFilters["spotConfirmed"] })}
            >
              {SPOT_FILTERS.map((value) => (
                <AdminSelectOption key={value} value={value}>{SPOT_FILTER_LABELS[value]}</AdminSelectOption>
              ))}
            </AdminSelect>
          </div>
          <div role="group" aria-label="Show" className="flex flex-wrap gap-1">
            {CANCELLED_FILTERS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={filters.cancelled === value}
                className={cn(
                  "inline-flex min-h-11 items-center rounded-lg border px-3 text-sm font-medium transition-colors",
                  filters.cancelled === value
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
                onClick={() => navigate({ cancelled: value })}
              >
                {CANCELLED_FILTER_LABELS[value]}
              </button>
            ))}
          </div>
        </div>
      </AdminPanel>

      {page.items.length === 0 ? (
        <AdminPanel>
          <p className="text-sm text-muted-foreground">
            {page.totalCount === 0 ? "No sign-ups match these filters yet." : "This page is empty. Go back to the first page."}
          </p>
        </AdminPanel>
      ) : (
        <AdminPanel className={cn("p-0 sm:p-0", pending && "opacity-60")} aria-busy={pending || undefined}>
          <div className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)] gap-4 border-b border-border px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground md:grid">
            <span>Participant / contact</span>
            <span>Form &amp; price</span>
            <span>Spot &amp; payment</span>
            <span>Waivers</span>
          </div>
          <ul className="divide-y divide-border">
            {page.items.map((row) => (
              <SignupRow key={row.signup_id} row={row} timeZone={timeZone} onOpen={() => openSignup(row.signup_id)} />
            ))}
          </ul>
        </AdminPanel>
      )}

      <nav aria-label="Sign-up pages" className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
        <span>
          {page.totalCount === 0 ? "0 sign-ups" : `${firstShown}–${lastShown} of ${page.totalCount}`}
        </span>
        <span className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={pending || page.page <= 1}
            onClick={() => navigate({ page: page.page - 1 })}
          >
            Previous
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={pending || page.page >= page.totalPages}
            onClick={() => navigate({ page: page.page + 1 })}
          >
            Next
          </Button>
        </span>
      </nav>

      {drawer && (
        <AdminDialog
          open
          size="xl"
          title="Sign-up"
          analyticsName="signups-response-detail"
          onClose={() => setDrawer(null)}
        >
          {drawer.status === "loading" && <p className="text-sm text-muted-foreground">Loading…</p>}
          {drawer.status === "error" && (
            <div className="flex flex-col gap-3">
              <InlineNotice tone="error">{drawer.message}</InlineNotice>
              <Link href={`/admin/signups/responses/${drawer.signupId}`} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
                Open the sign-up page instead
              </Link>
            </div>
          )}
          {drawer.status === "ready" && (
            <SignupDetailPanel
              key={drawer.signupId}
              initial={drawer.detail}
              canEdit={canEdit}
              timeZone={timeZone}
              showPageLink
              onChanged={() => startTransition(() => router.refresh())}
            />
          )}
        </AdminDialog>
      )}
    </div>
  );
}

function SignupRow({ row, timeZone, onOpen }: { row: SignupListRow; timeZone: string; onOpen: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="grid w-full grid-cols-1 gap-2 px-4 py-3 text-left transition-colors hover:bg-accent md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)] md:gap-4"
      >
        <span className="min-w-0">
          <span className="block truncate font-body text-sm font-semibold text-foreground">{participantLabel(row)}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {row.contact_email} · {row.participant_type === "minor" ? "Kid" : "Adult"}
          </span>
          <span className="block text-xs text-muted-foreground">{formatDateTime(row.submitted_at, timeZone)}</span>
        </span>
        <span className="min-w-0 text-sm">
          <span className="block truncate text-foreground">{row.form_title}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {row.price_label ? `${row.price_label} · ${formatCents(row.amount_cents)}` : "Free"}
          </span>
        </span>
        <SpotPaymentBadges row={row} timeZone={timeZone} />
        <WaiverBadges row={row} />
      </button>
    </li>
  );
}
