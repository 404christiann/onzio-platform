"use client";

import { useEffect, type ComponentProps } from "react";
import Link, { useLinkStatus } from "next/link";
import { beginRouteChange, endRouteChange } from "@/lib/club-route-change";

/** Reports this link's pending navigation to ClubRouteChangeIndicator. Renders nothing. */
export function ClubPageLinkStatus({ target }: { target: string | null }) {
  // useLinkStatus only reports for a descendant of the Link, which is why this is a child component.
  const { pending } = useLinkStatus();
  useEffect(() => {
    if (!pending) return;
    const token = {};
    beginRouteChange(token, target);
    return () => endRouteChange(token);
  }, [pending, target]);
  return null;
}

/**
 * next/link for navigation between a club's public pages. Same props and markup as Link; while its navigation
 * is pending it drives the route-change indicator mounted in the club layout. Not for admin links.
 */
export default function ClubPageLink({ children, ...props }: ComponentProps<typeof Link>) {
  const path = typeof props.href === "string" ? props.href : props.href.pathname;
  const target = path ? path.split(/[?#]/)[0] || null : null;
  return (
    <Link {...props}>
      <ClubPageLinkStatus target={target} />
      {children}
    </Link>
  );
}
