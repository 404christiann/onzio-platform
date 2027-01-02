import { prefersReducedMotion, type MascotFace } from "./engine";

// What the mascot does, in the assistant's words. Every mood is made of moves the website's mascots already have.

export type MascotKind = "ball" | "trophy";
/** idle looks around; thinking works until the mood changes; the rest play once and go back to looking around. */
export type MascotMood = "idle" | "thinking" | "happy" | "nod" | "unsure";

type Beat = [atMs: number, run: (face: MascotFace) => void];
const ONCE: Record<"happy" | "nod" | "unsure", readonly Beat[]> = {
  happy: [
    [0, (face) => face.squint(true)],
    [60, (face) => face.hop(34)],
    [1300, (face) => face.squint(false)],
  ],
  nod: [
    [0, (face) => { face.look(0, -16); face.nod(); }],
    [300, (face) => face.look(0, 6)],
    [560, (face) => { face.look(0, -16); face.nod(); }],
    [860, (face) => face.look(0, 0)],
  ],
  unsure: [
    [0, (face) => face.look(-26, 4)],
    [800, (face) => face.look(26, 4)],
    [1500, (face) => face.blink({ slow: true })],
    [2300, (face) => face.look(0, 0, "drift")],
  ],
};

/** Spots the eyes visit when idle, in degrees from rest. */
const SPOTS: readonly (readonly [lon: number, lat: number])[] = [[0, 0], [24, 10], [-26, 6], [12, -20], [-16, -14], [30, -4], [0, 16]];
/** The website's ball looks around a little slower than its trophy. */
const DART_MS = { ball: [2600, 5200], trophy: [2000, 4000] } as const;
const BLINK_MS = [3200, 6000] as const;
const between = ([least, most]: readonly [number, number]) => least + Math.random() * (most - least);

/** A quick answer never turns the ball into dots. The trophy just looks up, so it starts at once. */
const THINKS_AFTER_MS: Record<MascotKind, number> = { ball: 500, trophy: 0 };
/** From a mood's last move to looking around again. */
const REST_MS = 250;

/** Plays a mood and returns what stops it. */
export function playMood(face: MascotFace, kind: MascotKind, mood: MascotMood): () => void {
  let timers: number[] = [];
  const later = (run: () => void, ms: number) => {
    const timer = window.setTimeout(() => {
      timers = timers.filter((other) => other !== timer);
      run();
    }, ms);
    timers.push(timer);
  };

  /** The eyes dart between spots, never the same one twice, and blink on a clock of their own. */
  function lookAround() {
    if (prefersReducedMotion()) return;
    let at = SPOTS[0];
    const blink = () => {
      face.blink({ twice: Math.random() < 0.18 });
      later(blink, between(BLINK_MS));
    };
    const dart = () => {
      const others = SPOTS.filter((spot) => spot !== at);
      const next = others[Math.floor(Math.random() * others.length)];
      // A long way to look sometimes takes a blink.
      if (Math.hypot(next[0] - at[0], next[1] - at[1]) > 30 && Math.random() < 0.5) face.blink();
      face.look(next[0], next[1]);
      at = next;
      later(dart, between(DART_MS[kind]));
    };
    later(blink, BLINK_MS[0] * 0.6);
    later(dart, DART_MS[kind][0]);
  }

  const wait = face.setThinking(false);
  if (mood === "thinking") {
    later(() => face.setThinking(true), THINKS_AFTER_MS[kind]);
  } else if (mood === "idle") {
    later(lookAround, wait);
  } else {
    const beats = ONCE[mood];
    for (const [at, run] of beats) later(() => run(face), wait + at);
    later(lookAround, wait + beats[beats.length - 1][0] + REST_MS);
  }
  return () => {
    for (const timer of timers) window.clearTimeout(timer);
    face.squint(false);
    face.look(0, 0, "drift");
  };
}
