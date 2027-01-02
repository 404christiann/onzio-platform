import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MascotFace } from "@/lib/onzio-mascot/engine";
import { playMood, type MascotKind, type MascotMood } from "@/lib/onzio-mascot/moods";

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
  it("looks around every 2 to 4 seconds, never at the same spot twice in a row", () => {
    const start = performance.now();
    play("idle");
    vi.advanceTimersByTime(600_000);
    const looks = log.filter((entry) => entry.move === "look");
    expect(looks[0].at - start).toBe(2000);
    looks.slice(1).forEach((look, index) => {
      const held = look.at - looks[index].at;
      expect(held).toBeGreaterThanOrEqual(1999);
      expect(held).toBeLessThanOrEqual(4001);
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
