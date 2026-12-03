// Shared browser-fixture stand-in for `next/navigation` and `next/link` (aliased by the Vite fixture servers).
// usePathname defaults to "/admin/homepage", which every fixture relied on; a fixture page may override it with
// <html data-mock-pathname="/admin/...">. router.push writes the destination into the first <output>, when one exists.
import type { AnchorHTMLAttributes, ReactNode } from "react";

export function useRouter() {
  return {
    push: (href: string) => { const output = document.querySelector("output"); if (output) output.textContent = href; },
    replace: () => {},
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => Promise.resolve(),
  };
}
export function usePathname() { return document.documentElement.dataset.mockPathname ?? "/admin/homepage"; }
export function useSearchParams() { return new URLSearchParams(location.search); }
export function useParams() { return {}; }
export function useSelectedLayoutSegment() { return null; }
export function useSelectedLayoutSegments() { return []; }
export function useLinkStatus() { return { pending: false }; }

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { children?: ReactNode; href?: string; prefetch?: boolean | null; replace?: boolean; scroll?: boolean; shallow?: boolean };
export default function Link({ children, prefetch: _prefetch, replace: _replace, scroll: _scroll, shallow: _shallow, ...props }: LinkProps) {
  return <a {...props}>{children}</a>;
}
