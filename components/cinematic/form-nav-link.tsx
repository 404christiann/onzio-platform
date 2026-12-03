"use client";

import type { ComponentProps } from "react";
import Link from "@/components/ClubPageLink";
import type { CinematicHomepageContent, CinematicNavDestination } from "@/lib/cinematic-homepage-content";
import { renderableLink } from "@/lib/link-destination";

/** A page that redirects off-site (its route 307s to the club's form) gets a plain anchor: next/link's RSC prefetch of it fails CORS.
 * `prefetch={false}` is for a page that might redirect: it keeps client-side navigation without the prefetch. */
export function NavLink({ externalRedirect, prefetch, ...props }: Omit<ComponentProps<"a">, "href" | "ref"> & { href: string; externalRedirect?: boolean; prefetch?: false }) {
  return externalRedirect ? <a {...props} /> : <Link {...props} prefetch={prefetch} />;
}

/** The same data and check the tryouts, media credentials and national anthem routes use to decide whether to redirect.
 * Until the content arrives (the layout's server read failed and it loads on the client) whether a form page
 * redirects is unknown, so it keeps ClubPageLink without the prefetch that would fail CORS if it does. */
export function formLink(content: CinematicHomepageContent | null | undefined, key?: CinematicNavDestination): { externalRedirect?: boolean; prefetch?: false } {
  return !key ? {} : content == null ? { prefetch: false } : { externalRedirect: !!renderableLink(content.navigation.destinations[key]) };
}
