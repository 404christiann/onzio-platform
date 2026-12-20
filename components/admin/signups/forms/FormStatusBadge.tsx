import type { FormStatus } from "@/lib/signups/forms-schema";
import { cn } from "@/lib/utils";

const STATUS = {
  draft: { label: "Draft", className: "bg-muted text-muted-foreground" },
  open: { label: "Open", className: "bg-success/10 text-success" },
  closed: { label: "Closed", className: "bg-warning/10 text-warning-ink" },
} as const satisfies Record<FormStatus, { label: string; className: string }>;

export function FormStatusBadge({ status, archived }: { status: FormStatus; archived: boolean }) {
  const { label, className } = archived
    ? { label: "Archived", className: "bg-muted text-muted-foreground" }
    : STATUS[status];
  return (
    <span className={cn("inline-flex w-fit flex-none items-center rounded-full px-2.5 py-1 text-xs font-semibold", className)}>
      {label}
    </span>
  );
}
