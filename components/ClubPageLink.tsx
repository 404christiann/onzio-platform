"use client";

import { useEffect, useRef, type ComponentProps } from "react";
import Link, { useLinkStatus } from "next/link";
import { beginRouteChange, detachRouteChange, endRouteChange } from "@/lib/club-route-change";

/**
 * Reports this link's pending navigation to ClubRouteChangeIndicator. Renders nothing. `destination` is the
 * link's pathname + search when known.
 */
export function ClubPageLinkStatus({ target, destination = null }: { target: string | null; destination?: string | null }) {
  // useLinkStatus only reports for a descendant of the Link, which is why this is a child component.
  const { pending } = useLinkStatus();
  // Declared before the pending effect so that on unmount this cleanup has already run when that one does.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!pending) return;
    const token = {};
    beginRouteChange(token, target, undefined, destination);
    return () => {
      // Still mounted: `pending` went back to false, so the navigation is over. Unmounted (a menu that closes
      // on click): the navigation is still running, so the store keeps it until the URL changes.
      if (mounted.current) endRouteChange(token);
      else detachRouteChange(token);
    };
  }, [pending, target, destination]);
  return null;
}

/**
 * next/link for navigation between a club's public pages. Same props and markup as Link; while its navigation
 * is pending it drives the route-change indicator mounted in the club layout. Not for admin links.
 */
export default function ClubPageLink({ children, ...props }: ComponentProps<typeof Link>) {
  const path = typeof props.href === "string" ? props.href : props.href.pathname;
  const target = path ? path.split(/[?#]/)[0] || null : null;
  const destination = typeof props.href === "string" ? props.href.split("#")[0] || null : null;
  return (
    <Link {...props}>
      <ClubPageLinkStatus target={target} destination={destination} />
      {children}
    </Link>
  );
}
