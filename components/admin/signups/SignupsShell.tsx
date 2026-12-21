"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { AdminPage, AdminPageHeader } from "@/components/admin/AdminPage";
import { cn } from "@/lib/utils";

// SIGNUPS P3: the Sign-ups v2 section frame. Header plus the section's own sub-navigation. Links
// (not buttons), so the classic unsaved-changes guard catches a click away from a dirty form.

const SECTIONS = [
  { href: "/admin/signups/responses", label: "Sign-ups" },
  { href: "/admin/signups/forms", label: "Forms" },
  { href: "/admin/signups/payment-methods", label: "Ways to pay" },
] as const;

export function SignupsShell({ children, readOnly }: { children: ReactNode; readOnly: boolean }) {
  const pathname = usePathname() ?? "";
  return (
    <AdminPage data-admin-signups="">
      <AdminPageHeader
        breadcrumb="Sign-ups"
        title="Sign-ups"
        description="View sign-ups, build forms, and choose how families pay."
      />
      <nav aria-label="Sign-ups sections" className="-mt-2 border-b border-border">
        <ul className="flex gap-1 overflow-x-auto">
          {SECTIONS.map((section) => {
            const current = pathname === section.href || pathname.startsWith(`${section.href}/`);
            return (
              <li key={section.href}>
                <Link
                  href={section.href}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium transition-colors",
                    current
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {section.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      {readOnly && (
        <p role="status" className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning-ink">
          Editing is paused for this club right now. You can still look at your sign-ups, forms and ways to pay, and record payments.
        </p>
      )}
      {children}
    </AdminPage>
  );
}
