import type { FormAvailability } from "@/lib/signups/form-dates";
import { cn } from "@/lib/utils";

const STATUS = {
  draft: { label: "Draft", className: "bg-muted text-muted-foreground" },
  scheduled: { label: "Opens later", className: "bg-primary/10 text-primary" },
  open: { label: "Open", className: "bg-success/10 text-success" },
  closed: { label: "Closed", className: "bg-warning/10 text-warning-ink" },
  // Shown until the daily cron catches the stored status up; sign-ups have already stopped.
  closed_by_date: { label: "Closed by date", className: "bg-warning/10 text-warning-ink" },
  archived: { label: "Archived", className: "bg-muted text-muted-foreground" },
} as const satisfies Record<FormAvailability, { label: string; className: string }>;

export const AVAILABILITY_LABELS = Object.fromEntries(Object.entries(STATUS).map(([id, { label }]) => [id, label])) as Record<FormAvailability, string>;

export function FormStatusBadge({ availability }: { availability: FormAvailability }) {
  const { label, className } = STATUS[availability];
  return (
    <span className={cn("inline-flex w-fit flex-none items-center rounded-full px-2.5 py-1 text-xs font-semibold", className)}>
      {label}
    </span>
  );
}
