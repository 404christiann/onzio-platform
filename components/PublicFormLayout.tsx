import type { ReactNode } from "react";

/**
 * Space for the club site's header above a public form page. Most templates float the header over the
 * page, which would cover the form's title; the cinematic template keeps its header in the page flow.
 */
export default function PublicFormLayout({ children }: { children: ReactNode }) {
  return <div className="pt-20 sm:pt-24 [.cinematic-main_&]:pt-0">{children}</div>;
}
