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
const SPOTS = [[0, 0], [24, 10], [-26, 6], [12, -20], [-16, -14], [30, -4], [0, 16]] as const;

/** The ball is a row of dots until this long after it stops thinking; a mood waits for it to be a ball again. */
const BACK_FROM_DOTS_MS = 1400;

/** A quick answer never turns the ball into dots. */
const THINKS_AFTER_MS = 500;

/** Plays a mood and returns what stops it. */
export function playMood(face: MascotFace, mood: MascotMood): () => void {
  const timers: number[] = [];
  const later = (run: () => void, ms: number) => timers.push(window.setTimeout(run, ms));
  const lookAround = () => {
    if (prefersReducedMotion()) return;
    const [lon, lat] = SPOTS[Math.floor(Math.random() * SPOTS.length)];
    if (Math.random() < 0.4) face.blink({ twice: Math.random() < 0.2 });
    face.look(lon, lat);
    later(lookAround, 2600 + Math.random() * 2600);
  };

  const wasThinking = face.setThinking(false);
  if (mood === "thinking") {
    face.look(0, -24, "drift");
    later(() => face.setThinking(true), THINKS_AFTER_MS);
  } else {
    const start = wasThinking && !prefersReducedMotion() ? BACK_FROM_DOTS_MS : 0;
    const beats = mood === "idle" ? [] : ONCE[mood];
    for (const [at, run] of beats) later(() => run(face), start + at);
    later(lookAround, start + (beats.at(-1)?.[0] ?? 0) + 1600);
  }
  return () => {
    for (const timer of timers) window.clearTimeout(timer);
    face.squint(false);
  };
}
