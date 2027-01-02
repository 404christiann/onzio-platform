import type { ReactNode } from "react";

import { AdminPanel } from "@/components/admin/AdminPage";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** What a page shows in place of its content when that content could not be loaded: what happened, then one way to try again. */
export function AdminLoadError({
  message,
  actionLabel = "Try again",
  disabled,
  bare = false,
  onRetry,
}: {
  message: ReactNode;
  actionLabel?: string;
  disabled?: boolean;
  /** Inside a box that already has its own border. */
  bare?: boolean;
  onRetry: () => void;
}) {
  return (
    <AdminPanel className={cn("flex min-h-64 flex-col items-center justify-center gap-5 text-center", bare && "rounded-none border-0 shadow-none")}>
      <p role="alert" className="max-w-md text-sm leading-6 text-foreground [overflow-wrap:anywhere]">
        {message}
      </p>
      <Button type="button" className="min-h-11" disabled={disabled} onClick={onRetry}>
        {actionLabel}
      </Button>
    </AdminPanel>
  );
}
