import type { PublishCheck } from "@/lib/signups/forms-schema";
import { cn } from "@/lib/utils";

/** The five checks the database runs before it opens a form (assert_form_publishable). */
export function PublishChecklist({ checks }: { checks: readonly PublishCheck[] }) {
  return (
    <ul className="flex flex-col gap-1" aria-label="Ready to publish checklist" data-signups-publish-checklist="">
      {checks.map((check) => {
        const state = !check.applies ? "skip" : check.passed ? "pass" : "fail";
        return (
          <li key={check.id} data-check={check.id} data-state={state} className="flex items-center gap-2 text-sm">
            <span
              aria-hidden="true"
              className={cn(
                "grid size-5 flex-none place-items-center rounded-full text-xs font-bold",
                state === "pass" && "bg-success/10 text-success",
                state === "fail" && "bg-warning/10 text-warning-ink",
                state === "skip" && "bg-muted text-muted-foreground",
              )}
            >
              {state === "pass" ? "✓" : state === "fail" ? "!" : "–"}
            </span>
            <span className={cn(state === "skip" ? "text-muted-foreground" : "text-foreground")}>
              {check.label}
              <span className="sr-only">{state === "pass" ? " (done)" : state === "fail" ? " (missing)" : " (not needed)"}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
