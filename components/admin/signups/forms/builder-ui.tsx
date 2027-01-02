import type { ReactNode } from "react";

import { AdminPanel } from "@/components/admin/AdminPage";
import { cn } from "@/lib/utils";

// Small shared pieces for the sign-ups form builder and Ways to pay screens.

export function BuilderSection({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <AdminPanel className={cn("flex flex-col gap-4", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-body text-base font-semibold text-foreground">{title}</h2>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </AdminPanel>
  );
}

export function CheckboxRow({
  checked,
  onChange,
  label,
  description,
  disabled = false,
  id,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  id?: string;
}) {
  return (
    <label className={cn("flex min-h-11 items-start gap-3 py-1", disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer")}>
      <input
        id={id}
        type="checkbox"
        className="mt-0.5 size-5 flex-none accent-primary"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        {description && <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>}
      </span>
    </label>
  );
}

export function Pill({ tone = "muted", children }: { tone?: "muted" | "success" | "warning" | "info"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex w-fit flex-none items-center rounded-full px-2 py-0.5 text-xs font-semibold",
        tone === "muted" && "bg-muted text-muted-foreground",
        tone === "success" && "bg-success/10 text-success",
        tone === "warning" && "bg-warning/10 text-warning-ink",
        tone === "info" && "bg-primary/10 text-primary",
      )}
    >
      {children}
    </span>
  );
}

export function InlineNotice({ tone = "info", children }: { tone?: "info" | "warning" | "error" | "success"; children: ReactNode }) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "rounded-xl border px-4 py-3 text-sm",
        tone === "info" && "border-border bg-muted/40 text-foreground",
        tone === "warning" && "border-warning/30 bg-warning/10 text-warning-ink",
        tone === "error" && "border-destructive/30 bg-destructive/10 text-destructive",
        tone === "success" && "border-success/30 bg-success/10 text-success",
      )}
    >
      {children}
    </div>
  );
}

export const ICON_BUTTON_CLASS =
  "inline-flex size-11 items-center justify-center rounded-[10px] border border-border bg-background text-sm text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40";
