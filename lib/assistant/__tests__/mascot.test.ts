import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ballModel } from "@/lib/onzio-mascot/ball";
import { startMascot, type MascotFace } from "@/lib/onzio-mascot/engine";
import { playMood, type MascotKind, type MascotMood } from "@/lib/onzio-mascot/moods";
import { trophyModel } from "@/lib/onzio-mascot/trophy";

// What the mascot does and when, as on the Onzio website. How each move looks is the engine's job.

let reduced = false;
let settles = 0;
let log: { at: number; move: string; args: unknown[] }[] = [];

const face = new Proxy({} as MascotFace, {
  get: (_, move: string) => (...args: unknown[]) => {
    log.push({ at: performance.now(), move, args });
    return move === "setThinking" ? (args[0] ? 0 : settles) : undefined;
  },
});
const play = (mood: MascotMood, kind: MascotKind = "ball") => {
  log = [];
  return playMood(face, kind, mood);
};
const times = (move: string) => log.filter((entry) => entry.move === move).map((entry) => entry.at);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("window", { setTimeout, clearTimeout, matchMedia: () => ({ matches: reduced }) });
  reduced = false;
  settles = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the mascot's moods", () => {
  it.each([["ball", 2600, 5200], ["trophy", 2000, 4000]] as const)("%s looks around every %i to %i ms, never at the same spot twice in a row", (kind, least, most) => {
    const start = performance.now();
    play("idle", kind);
    vi.advanceTimersByTime(600_000);
    const looks = log.filter((entry) => entry.move === "look");
    expect(looks[0].at - start).toBe(least);
    looks.slice(1).forEach((look, index) => {
      const held = look.at - looks[index].at;
      expect(held).toBeGreaterThanOrEqual(least - 1);
      expect(held).toBeLessThanOrEqual(most + 1);
      expect(look.args).not.toEqual(looks[index].args);
    });
  });

  it("blinks on its own clock, with or without a look", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.9); // No blink with a dart, no double blink.
    const start = performance.now();
    play("idle");
    vi.advanceTimersByTime(20_000);
    const blinks = times("blink").map((at) => at - start);
    expect(blinks[0]).toBe(1920);
    expect(blinks[1] - blinks[0]).toBeCloseTo(5720, -1);
    expect(times("look").map((at) => at - start)).not.toContain(blinks[1]);
  });

  it("turns the ball into dots only when an answer takes a moment; the trophy looks up at once", () => {
    const thinks = () => log.some((entry) => entry.move === "setThinking" && entry.args[0] === true);
    play("thinking");
    vi.advanceTimersByTime(499);
    expect(thinks()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(thinks()).toBe(true);
    play("thinking", "trophy");
    vi.advanceTimersByTime(0);
    expect(thinks()).toBe(true);
  });

  it("waits until the ball is a ball again before it hops", () => {
    settles = 1350;
    const start = performance.now();
    play("happy");
    vi.advanceTimersByTime(3000);
    expect(times("hop").map((at) => at - start)).toEqual([1410]);
  });

  it("stops everything and looks ahead when the mood changes", () => {
    const stop = play("idle");
    stop();
    expect(log.at(-1)).toMatchObject({ move: "look", args: [0, 0, "drift"] });
    const before = log.length;
    vi.advanceTimersByTime(60_000);
    expect(log).toHaveLength(before);
  });

  it("does not look around with reduced motion", () => {
    reduced = true;
    play("idle");
    vi.advanceTimersByTime(60_000);
    expect(log.filter((entry) => entry.move !== "setThinking")).toEqual([]);
  });
});

describe("the mascot's body", () => {
  /** Just enough of a page to run the real engine: every element keeps its style and attributes. */
  function start(kind: MascotKind) {
    const parts = new Map<string, { style: Record<string, string>; attributes: Record<string, string>; setAttribute: (name: string, value: string) => void }>();
    const part = (selector: string) => {
      if (!parts.has(selector)) {
        const attributes: Record<string, string> = {};
        parts.set(selector, { style: {}, attributes, setAttribute: (name, value) => { attributes[name] = value; } });
      }
      return parts.get(selector)!;
    };
    const root = { clientWidth: 76, querySelector: part, querySelectorAll: (selector: string) => [part(selector)] } as unknown as HTMLElement;
    vi.stubGlobal("requestAnimationFrame", (run: (now: number) => void) => setTimeout(() => run(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
    const mascot = startMascot(root, kind === "trophy" ? trophyModel(root) : ballModel(root));
    return { ...mascot, part };
  }
  const tipped = (transform: string) => {
    const [across, down] = transform.slice(7).split(",").map(Number);
    return Math.abs((Math.atan2(down, across) * 180) / Math.PI);
  };

  it("hops upright, whenever in its rocking the trophy stops thinking", () => {
    for (let moment = 1300; moment < 2600; moment += 50) {
      const { face: trophy, part, stop } = start("trophy");
      const stopThinking = playMood(trophy, "trophy", "thinking");
      vi.advanceTimersByTime(moment);
      stopThinking();
      const stopHappy = playMood(trophy, "trophy", "happy");
      let most = 0;
      for (let at = 0; at < 2500; at += 16) {
        vi.advanceTimersByTime(16);
        most = Math.max(most, tipped(part("[data-body]").style.transform));
      }
      expect(most, `stopped after ${moment} ms`).toBeLessThan(4);
      stopHappy();
      stop();
    }
  });

  it.each(["ball", "trophy"] as const)("keeps the %s's eyes and body still with reduced motion, and still smiles", (kind) => {
    reduced = true;
    const { face: real, part, stop } = start(kind);
    const pose = () => [part('[data-eye="0"]').attributes.transform, part('[data-eye="1"]').attributes.transform, part("[data-body]").style.transform];
    const lids = () => part('[data-lid="0"]').attributes.d;
    const [still, open] = [pose(), lids()];
    for (const mood of ["nod", "unsure", "thinking", "idle", "happy"] as const) {
      const stopMood = playMood(real, kind, mood);
      for (let at = 0; at < 2600; at += 50) {
        vi.advanceTimersByTime(50);
        expect(pose(), mood).toEqual(still);
        if (mood !== "happy") expect(lids(), mood).toBe(open);
        else if (at === 500) expect(lids()).not.toBe(open);
      }
      stopMood();
    }
    stop();
  });
});
