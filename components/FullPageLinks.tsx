"use client";

import { useFullPageLinks } from "@/hooks/useFullPageLinks";

/**
 * Mounted on the two token pages. Their Referrer-Policy: no-referrer belongs to the document, so a
 * client-side route change would carry it to the next page, where the video CDN refuses requests with
 * no referrer.
 */
export function FullPageLinks() {
  useFullPageLinks();
  return null;
}
