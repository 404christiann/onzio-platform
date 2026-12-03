/** @vitest-environment jsdom */
import { act, useRef, type DependencyList, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const gsapMock = vi.hoisted(() => {
  const revert = vi.fn();
  const context = vi.fn((setup: (self: unknown) => void, _scope?: unknown) => {
    setup({});
    return { revert };
  });
  return { revert, context };
});
vi.mock("gsap", () => ({ gsap: { context: gsapMock.context } }));

import { useGsapContext } from "@/hooks/useGsapContext";
import { useInterval } from "@/hooks/useInterval";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useNearViewport, type NearViewportOptions } from "@/hooks/useNearViewport";
import { REDUCED_MOTION_QUERY, useReducedMotion } from "@/hooks/useReducedMotion";
import { useTimeout } from "@/hooks/useTimeout";

let container: HTMLDivElement;
let root: Root;
let mounted = false;

function render(element: ReactElement) {
  act(() => root.render(element));
}

function unmount() {
  if (!mounted) return;
  mounted = false;
  act(() => root.unmount());
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mounted = true;
});

afterEach(() => {
  unmount();
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useGsapContext", () => {
  function GsapProbe({ setup, deps }: { setup: () => void; deps: DependencyList }) {
    const scope = useRef<HTMLDivElement>(null);
    useGsapContext(setup, scope, deps);
    return <div ref={scope} data-scope="" />;
  }

  beforeEach(() => {
    gsapMock.context.mockClear();
    gsapMock.revert.mockClear();
  });

  it("runs setup in a context scoped to the ref and reverts it on unmount", () => {
    const setup = vi.fn();
    render(<GsapProbe setup={setup} deps={[1]} />);
    expect(gsapMock.context).toHaveBeenCalledTimes(1);
    expect(gsapMock.context.mock.calls[0][1]).toBe(container.querySelector("[data-scope]"));
    expect(setup).toHaveBeenCalledTimes(1);
    expect(gsapMock.revert).not.toHaveBeenCalled();

    unmount();
    expect(gsapMock.revert).toHaveBeenCalledTimes(1);
  });

  it("reverts and re-runs only when deps change", () => {
    const setup = vi.fn();
    render(<GsapProbe setup={setup} deps={[1]} />);
    render(<GsapProbe setup={setup} deps={[1]} />);
    expect(gsapMock.context).toHaveBeenCalledTimes(1);
    expect(gsapMock.revert).not.toHaveBeenCalled();

    render(<GsapProbe setup={setup} deps={[2]} />);
    expect(gsapMock.revert).toHaveBeenCalledTimes(1);
    expect(gsapMock.context).toHaveBeenCalledTimes(2);
    expect(setup).toHaveBeenCalledTimes(2);
  });
});

describe.each([
  { name: "useInterval", useTimer: useInterval, repeats: true },
  { name: "useTimeout", useTimer: useTimeout, repeats: false },
])("$name", ({ useTimer, repeats }) => {
  function TimerProbe({ callback, delay }: { callback: () => void; delay: number | null }) {
    useTimer(callback, delay);
    return null;
  }

  beforeEach(() => {
    // Only the timers the hooks use, so getTimerCount counts nothing of React's.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });

  it(`fires at the delay${repeats ? " and keeps firing" : " once"}`, () => {
    const callback = vi.fn();
    render(<TimerProbe callback={callback} delay={1000} />);
    act(() => vi.advanceTimersByTime(999));
    expect(callback).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(callback).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1000));
    expect(callback).toHaveBeenCalledTimes(repeats ? 2 : 1);
  });

  it("does nothing with a null delay and cancels a pending timer when the delay becomes null", () => {
    const callback = vi.fn();
    render(<TimerProbe callback={callback} delay={null} />);
    expect(vi.getTimerCount()).toBe(0);

    render(<TimerProbe callback={callback} delay={1000} />);
    act(() => vi.advanceTimersByTime(500));
    render(<TimerProbe callback={callback} delay={null} />);
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(5000));
    expect(callback).not.toHaveBeenCalled();
  });

  it("uses the latest callback without restarting the timer", () => {
    const first = vi.fn();
    const second = vi.fn();
    render(<TimerProbe callback={first} delay={1000} />);
    act(() => vi.advanceTimersByTime(600));
    render(<TimerProbe callback={second} delay={1000} />);
    // A restart would push the call to 1600ms; the original timer fires at 1000ms.
    act(() => vi.advanceTimersByTime(400));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("clears the timer on unmount", () => {
    const callback = vi.fn();
    render(<TimerProbe callback={callback} delay={1000} />);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(5000));
    expect(callback).not.toHaveBeenCalled();
  });
});

describe("useMediaQuery and useReducedMotion", () => {
  type Listener = () => void;
  const state = new Map<string, { matches: boolean; listeners: Set<Listener> }>();
  const entry = (query: string) => {
    let current = state.get(query);
    if (!current) {
      current = { matches: false, listeners: new Set() };
      state.set(query, current);
    }
    return current;
  };
  const setMatches = (query: string, matches: boolean) => {
    const current = entry(query);
    current.matches = matches;
    act(() => current.listeners.forEach((listener) => listener()));
  };

  function QueryProbe({ query }: { query: string }) {
    return <span>{String(useMediaQuery(query))}</span>;
  }
  function MotionProbe() {
    return <span>{String(useReducedMotion())}</span>;
  }

  beforeEach(() => {
    state.clear();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        media: query,
        get matches() {
          return entry(query).matches;
        },
        addEventListener: (_type: string, listener: Listener) => entry(query).listeners.add(listener),
        removeEventListener: (_type: string, listener: Listener) => entry(query).listeners.delete(listener),
      })),
    });
  });

  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it("is false for an unmatched query and follows change events", () => {
    render(<QueryProbe query="(min-width: 900px)" />);
    expect(container.textContent).toBe("false");
    expect(entry("(min-width: 900px)").listeners.size).toBe(1);

    setMatches("(min-width: 900px)", true);
    expect(container.textContent).toBe("true");
    setMatches("(min-width: 900px)", false);
    expect(container.textContent).toBe("false");
  });

  it("is true on subscribe for a matching query and unsubscribes on unmount", () => {
    entry("(min-width: 900px)").matches = true;
    render(<QueryProbe query="(min-width: 900px)" />);
    expect(container.textContent).toBe("true");
    unmount();
    expect(entry("(min-width: 900px)").listeners.size).toBe(0);
  });

  it("renders false on the server even when the query matches", () => {
    entry("(min-width: 900px)").matches = true;
    entry(REDUCED_MOTION_QUERY).matches = true;
    expect(renderToString(<QueryProbe query="(min-width: 900px)" />)).toBe("<span>false</span>");
    expect(renderToString(<MotionProbe />)).toBe("<span>false</span>");
  });

  it("useReducedMotion watches the reduced-motion query", () => {
    render(<MotionProbe />);
    expect(container.textContent).toBe("false");
    expect(entry(REDUCED_MOTION_QUERY).listeners.size).toBe(1);
    setMatches(REDUCED_MOTION_QUERY, true);
    expect(container.textContent).toBe("true");
  });
});

describe("useNearViewport", () => {
  type Instance = {
    callback: IntersectionObserverCallback;
    options?: IntersectionObserverInit;
    observe: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  };
  let observers: Instance[];

  function NearProbe({ attach = true, ...options }: NearViewportOptions & { attach?: boolean }) {
    const { ref, near } = useNearViewport(options);
    return attach ? <div ref={ref}>{String(near)}</div> : <div>{String(near)}</div>;
  }

  const report = (instance: Instance, isIntersecting: boolean) => {
    act(() => instance.callback([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver));
  };

  beforeEach(() => {
    observers = [];
    vi.stubGlobal("IntersectionObserver", class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        observers.push({ callback, options, observe: this.observe, disconnect: this.disconnect });
      }
    });
  });

  it("becomes near when the element intersects, then stops watching", () => {
    render(<NearProbe />);
    expect(container.textContent).toBe("false");
    expect(observers).toHaveLength(1);
    const [observer] = observers;
    expect(observer.options).toEqual({ rootMargin: "240px" });
    expect(observer.observe).toHaveBeenCalledWith(container.firstElementChild);

    report(observer, false);
    expect(container.textContent).toBe("false");

    report(observer, true);
    expect(container.textContent).toBe("true");
    expect(observer.disconnect).toHaveBeenCalled();
    expect(observers).toHaveLength(1);
  });

  // Intentional: the shared hook sets near when the ref has no element. The old
  // parameter-less copies returned early and stayed false; no current caller hits this.
  it("sets near to true when the ref has no element to watch", () => {
    render(<NearProbe attach={false} />);
    expect(container.textContent).toBe("true");
    expect(observers).toHaveLength(0);
  });

  it("is near from the start when disabled", () => {
    render(<NearProbe enabled={false} />);
    expect(container.textContent).toBe("true");
    expect(observers).toHaveLength(0);
  });

  it("disconnects on unmount before intersecting", () => {
    render(<NearProbe rootMargin="0px" />);
    const [observer] = observers;
    expect(observer.options).toEqual({ rootMargin: "0px" });
    unmount();
    expect(observer.disconnect).toHaveBeenCalled();
  });
});
