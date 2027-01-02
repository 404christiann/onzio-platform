"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

import { prefersReducedMotion } from "@/lib/onzio-mascot/engine";

const SLIDE = { duration: 680, easing: "cubic-bezier(.32, .72, 0, 1)" };

/**
 * The chat's movement, as on the Onzio website: a new request scrolls to the top of the thread and its words fly there
 * from the box, and whatever is added under it comes into view. `content` is what the thread shows and `count` how many
 * requests it has. Each one is a child of `turns` that starts with the words and ends with what came last.
 * Returns where to note the box's place when the words are sent.
 */
export function useChatThread(
  { thread, turns, field }: { thread: RefObject<HTMLElement | null>; turns: RefObject<HTMLElement | null>; field: RefObject<HTMLElement | null> },
  content: unknown,
  count: number,
): RefObject<DOMRect | null> {
  const sentFrom = useRef<DOMRect | null>(null);
  const shown = useRef({ count: 0, end: 0 });

  useLayoutEffect(() => {
    const box = thread.current;
    const list = turns.current;
    if (!box || !list) return;
    const before = shown.current;
    shown.current = { count, end: 0 };
    const turn = list.lastElementChild as HTMLElement | null;
    const newest = turn?.lastElementChild as HTMLElement | null | undefined;
    if (!turn || !newest) return;
    const end = newest.offsetTop + newest.offsetHeight;
    shown.current.end = end;
    const { paddingTop, paddingBottom } = getComputedStyle(box);
    if (count <= before.count) {
      // Something was added at the end: show it, a tall card from its first row. A change further up leaves the thread
      // where staff put it.
      const top = Math.min(end + parseFloat(paddingBottom) - box.clientHeight, newest.offsetTop - parseFloat(paddingTop));
      if (end > before.end + 1 && top > box.scrollTop + 1) box.scrollTo({ top, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      return;
    }
    const scrolled = box.scrollTop;
    box.scrollTop = turn.offsetTop - parseFloat(paddingTop);
    const carried = box.scrollTop - scrolled;
    const from = sentFrom.current;
    sentFrom.current = null;
    if (prefersReducedMotion()) return;
    if (carried) list.animate([{ transform: `translateY(${carried}px)` }, { transform: "none" }], SLIDE);
    const words = turn.firstElementChild as HTMLElement;
    if (!from || !field.current) return;
    const to = words.getBoundingClientRect();
    const pill = getComputedStyle(words);
    const x = from.left - to.left - parseFloat(pill.paddingLeft);
    const y = from.top - to.top - parseFloat(pill.paddingTop) - carried;
    words.animate([
      { transform: `translate(${x}px, ${y}px)`, backgroundColor: "transparent", color: getComputedStyle(field.current).color },
      { backgroundColor: "transparent", offset: 0.35 },
      { transform: "none", backgroundColor: pill.backgroundColor, color: pill.color },
    ], SLIDE);
  }, [thread, turns, field, content, count]);

  return sentFrom;
}
