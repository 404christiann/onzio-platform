import Link from "next/link";

import { AdminPanel } from "@/components/admin/AdminPage";
import { buttonVariants } from "@/components/ui/button";
import { FORM_KIND_LABELS } from "@/lib/signups/forms-schema";
import type { FormSummary } from "@/lib/signups/forms-service";

import { FormStatusBadge } from "./FormStatusBadge";

function FormRow({ form }: { form: FormSummary }) {
  return (
    <li>
      <Link
        href={`/admin/signups/forms/${form.id}`}
        className="flex min-h-14 flex-col gap-1 px-4 py-3 transition-colors hover:bg-accent sm:flex-row sm:items-center sm:gap-4"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate font-body text-sm font-semibold text-foreground">{form.title}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {FORM_KIND_LABELS[form.kind]} · /{form.slug}
            {form.capacity !== null ? ` · ${form.capacity} spots` : ""}
            {form.collectPayment ? " · Paid" : " · Free"}
          </span>
        </span>
        <FormStatusBadge status={form.status} archived={form.archived} />
      </Link>
    </li>
  );
}

export function FormsList({ forms, canEdit }: { forms: readonly FormSummary[]; canEdit: boolean }) {
  const current = forms.filter((form) => !form.archived);
  const archived = forms.filter((form) => form.archived);
  return (
    <div className="flex flex-col gap-4" data-signups-forms-list="">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-body text-base font-semibold text-foreground">Forms</h2>
        {canEdit && (
          <Link href="/admin/signups/forms/new" className={buttonVariants({ className: "min-h-11" })}>
            New form
          </Link>
        )}
      </div>
      {current.length === 0 ? (
        <AdminPanel>
          <p className="text-sm text-muted-foreground">
            No forms yet. Create one for registrations, tryouts, camps or anything else families sign up for.
          </p>
        </AdminPanel>
      ) : (
        <AdminPanel className="p-0 sm:p-0">
          <ul className="divide-y divide-border">
            {current.map((form) => <FormRow key={form.id} form={form} />)}
          </ul>
        </AdminPanel>
      )}
      {archived.length > 0 && (
        <details className="rounded-xl border border-border bg-card">
          <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-medium text-muted-foreground">
            Archived forms ({archived.length})
          </summary>
          <ul className="divide-y divide-border border-t border-border">
            {archived.map((form) => <FormRow key={form.id} form={form} />)}
          </ul>
        </details>
      )}
    </div>
  );
}
