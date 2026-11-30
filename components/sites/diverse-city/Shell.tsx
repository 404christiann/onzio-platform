"use client";

import type { ReactNode } from "react";
import { useHomepagePreview } from "@/lib/homepage-editor/preview-context";
import AcademyFontScope from "./FontScope";
import Footer from "./Footer";
import Nav from "./Nav";

/**
 * The one frame around every Academy page. Public routes and the editor
 * preview both render it. A preview shows the header and footer only in
 * playback, and never the loading-time footer guard.
 *
 * The public layout passes `header` and `footer` so each can wait on
 * branding in its own boundary; without them the shell renders Nav and
 * Footer itself. The page is never wrapped in a boundary here: a boundary
 * above `children` turns a missing article or program into HTTP 200.
 */
export default function AcademyShell({ children, header, footer }: { children: ReactNode; header?: ReactNode; footer?: ReactNode }) {
  const preview = useHomepagePreview();
  const publicPage = preview === null;
  const chrome = publicPage || Boolean(preview.playback);

  return (
    <AcademyFontScope>
      {/* Remove the footer and its links while the page loader is present so
          slow routes cannot scroll into a blank footer-sized area. */}
      {publicPage && <style>{`html:has([data-academy-page-loading]) footer { display: none; }`}</style>}
      {chrome && (header ?? <Nav />)}
      <main>{children}</main>
      {chrome && (footer ?? <Footer />)}
    </AcademyFontScope>
  );
}
