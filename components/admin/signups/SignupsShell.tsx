"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { AdminPage, AdminPageHeader } from "@/components/admin/AdminPage";
import { cn } from "@/lib/utils";

// SIGNUPS P3: the Sign-ups v2 section frame. Header plus the section's own sub-navigation. Links
// (not buttons), so the classic unsaved-changes guard catches a click away from a dirty form.
// SIGNUPS P8: Waivers joins the section, so a switched club has every sign-up tool in one place.

const WAIVERS_HREF = "/admin/signups/waivers";

/** Only for clubs with the Onzio assistant switched on. */
const ASSISTANT = { href: "/admin/signups/assistant", label: "Assistant" } as const;

const SECTIONS = [
  { href: "/admin/signups/forms", label: "Forms" },
  { href: "/admin/signups/responses", label: "Sign-ups" },
  { href: WAIVERS_HREF, label: "Waivers" },
  { href: "/admin/signups/payment-methods", label: "Ways to pay" },
] as const;

/** On a narrow phone the row scrolls sideways. Start with the current tab in view, without moving the page. */
function showTab(tab: HTMLElement | null) {
  const row = tab?.closest("ul");
  if (!tab || !row) return;
  const [view, box] = [row.getBoundingClientRect(), tab.getBoundingClientRect()];
  if (box.right > view.right) row.scrollLeft += box.right - view.right;
  else if (box.left < view.left) row.scrollLeft -= view.left - box.left;
}

export function SignupsSectionNav({ showWaivers = true, showAssistant = false }: { showWaivers?: boolean; showAssistant?: boolean }) {
  const pathname = usePathname() ?? "";
  const sections = [
    ...(showAssistant ? [ASSISTANT] : []),
    ...SECTIONS.filter((section) => showWaivers || section.href !== WAIVERS_HREF),
  ];
  return (
    <nav aria-label="Sign-ups sections" className="-mt-2 border-b border-border">
      <ul className="flex gap-1 overflow-x-auto">
        {sections.map((section) => {
          const current = pathname === section.href || pathname.startsWith(`${section.href}/`);
          return (
            <li key={section.href}>
              <Link
                ref={current ? showTab : undefined}
                href={section.href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-3 text-sm font-medium transition-colors",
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
  );
}

export function SignupsShell({
  children,
  readOnly,
  showWaivers = true,
  showAssistant = false,
}: {
  children: ReactNode;
  readOnly: boolean;
  showWaivers?: boolean;
  showAssistant?: boolean;
}) {
  return (
    <AdminPage data-admin-signups="">
      <AdminPageHeader
        breadcrumb="Sign-ups"
        title="Sign-ups"
        description="View sign-ups, build forms, and choose how families pay."
      />
      <SignupsSectionNav showWaivers={showWaivers} showAssistant={showAssistant} />
      {readOnly && (
        <p role="status" className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning-ink">
          Editing is paused for this club right now. You can still look at your sign-ups, forms and ways to pay, and record payments.
        </p>
      )}
      {children}
    </AdminPage>
  );
}
