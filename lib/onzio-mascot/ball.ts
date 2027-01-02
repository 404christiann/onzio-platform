import { rad, type MascotModel } from "./engine";
import { clampBallGaze } from "./safe-gaze";

// The soccer ball, Onzio's mascot for clubs. Its look never changes: the eyes keep the artwork's exact shape, size and
// lean, and sit on the ball's surface, so they narrow as they turn away. Only motion is added.

/** The ball in the 372 picture. */
export const BALL = { x: 185.96, y: 183.2, r: 122.6 };
const EYES = [
  { lon: -2.68, lat: 8.64, w: 0.2535, h: 0.5743 },
  { lon: 29.26, lat: 17.54, w: 0.2337, h: 0.5346 },
] as const;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const easeInOut = (value: number) => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(value));
const smooth = (value: number) => clamp01(value) ** 2 * (3 - 2 * clamp01(value));
const mix = (from: readonly number[], to: readonly number[], share: number) =>
  `rgb(${from.map((value, index) => Math.round(value + (to[index] - value) * share)).join(",")})`;

/** The thinking dots: pale green at rest, Onzio's green at each crest of the wave. */
const SOFT = [[220, 243, 225], [191, 230, 201]] as const;
const STRONG = [[70, 204, 98], [8, 122, 65]] as const;
const TIMES = { look: 400, shrink: 800, fade: 450, grow: 900, cycle: 950, lag: 0.75 };

/**
 * While it thinks, the ball shrinks into the middle of three dots that bob in a wave; afterwards it grows back and
 * opens its eyes. A small state machine, so thinking can start or stop at any moment without a jump.
 */
function thinkingDots(ball: HTMLElement, dots: readonly HTMLElement[]): Required<Pick<MascotModel, "think" | "settlesIn">> {
  let phase: "rest" | "look" | "shrink" | "wave" | "fade" | "grow" = "rest";
  let since = 0;
  let waveAt = 0;
  let small = 0;
  let out = 0;
  let strength = 0;
  let fadeFrom = 1;
  /** What is left of the way in, then the way back. */
  const settlesIn = (now: number) => {
    const left = { look: TIMES.look + TIMES.shrink, shrink: TIMES.shrink, wave: 0, fade: 0, grow: -TIMES.fade };
    if (phase === "rest") return 0;
    const at = phase === "wave" ? 0 : now - since;
    return Math.max(0, left[phase] + TIMES.fade + TIMES.grow - at);
  };
  const think: NonNullable<MascotModel["think"]> = (thinking, now, size, face) => {
    if (phase === "rest" && !thinking) return;
    const go = (next: typeof phase) => {
      phase = next;
      since = now;
    };
    const at = now - since;
    const dot = 0.095 * size;
    if (phase === "rest") {
      go("look");
      face.look(0, -30, "drift");
      face.blink({ slow: true });
      face.ground(0);
    } else if (phase === "look") {
      if (at > TIMES.look) go("shrink");
    } else if (phase === "shrink") {
      small = easeInOut(at / TIMES.shrink);
      out = easeInOut((at / TIMES.shrink - 0.25) / 0.75);
      if (at >= TIMES.shrink) {
        go("wave");
        waveAt = now;
      }
    } else if (phase === "wave") {
      strength = smooth((now - waveAt) / TIMES.fade);
      if (!thinking) {
        // From wherever the wave had got to, so a short think ends without a jolt.
        fadeFrom = strength;
        go("fade");
      }
    } else if (phase === "fade") {
      strength = fadeFrom * (1 - smooth(at / TIMES.fade));
      if (at >= TIMES.fade) {
        go("grow");
        face.look(0, 0, "instant");
        face.blink({ slow: true, open: true });
        face.ground(1);
      }
    } else {
      small = 1 - easeInOut(at / TIMES.grow);
      out = 1 - easeInOut(at / TIMES.grow / 0.7);
      if (at >= TIMES.grow) {
        small = out = 0;
        phase = "rest";
      }
    }
    const wave = (index: number) => Math.sin(((Math.PI * 2) / TIMES.cycle) * (now - waveAt) - index * TIMES.lag);
    // Its eyes sway with the wave.
    if (phase === "wave" || phase === "fade") {
      face.look(-20 * strength * Math.cos(((Math.PI * 2) / TIMES.cycle) * (now - waveAt) - TIMES.lag), -6, "drift");
    }
    const lift = (index: number) => -dot * 0.55 * strength * wave(index);
    const scale = 1 + (dot / ((BALL.r / 372) * size) - 1) * small;
    ball.style.transform = small > 0 ? `translateY(${lift(1).toFixed(2)}px) scale(${scale.toFixed(4)})` : "";
    dots.forEach((element, side) => {
      const index = side * 2;
      const level = strength * (0.5 + 0.5 * wave(index));
      element.style.width = element.style.height = `${(dot * 2).toFixed(2)}px`;
      element.style.transform = `translate(${((BALL.x / 372) * size + (index - 1) * dot * 2.7 * out - dot).toFixed(2)}px, ${((BALL.y / 372) * size + lift(index) - dot).toFixed(2)}px) scale(${smooth(out * 1.3).toFixed(3)})`;
      element.style.background = `linear-gradient(135deg, ${mix(SOFT[0], STRONG[0], level)}, ${mix(SOFT[1], STRONG[1], level)})`;
    });
  };
  return { think, settlesIn };
}

export function ballModel(root: HTMLElement): MascotModel {
  const body = root.querySelector<HTMLElement>("[data-body]")!;
  const shadow = root.querySelector<HTMLElement>("[data-shadow]")!;
  const stage = root.querySelector<HTMLElement>("[data-stage]")!;
  return {
    phys: {
      g: 2600, crouchMs: 110, crouch: 0.91, launchKick: 1.4, squashK: 620, squashZ: 0.42, stretchPerSpeed: 0.00016,
      maxStretch: 0.06, squashPerImpact: 0.017, restitution: 0.22, reboundAbove: 260, hopScale: 1,
    },
    clamp: clampBallGaze,
    eye(index, gazeLon, gazeLat) {
      const eye = EYES[index];
      const lon = rad(eye.lon + gazeLon);
      const lat = rad(eye.lat + gazeLat);
      return {
        x: BALL.x + BALL.r * Math.sin(lon) * Math.cos(lat),
        y: BALL.y - BALL.r * Math.sin(lat) * 0.95,
        w: Math.max(0, eye.w * BALL.r * Math.cos(lon)),
        h: eye.h * BALL.r * Math.sqrt(Math.max(0.1, Math.cos(lat))),
        tilt: -24,
      };
    },
    place({ y, q, shade, size }) {
      body.style.transform = `translateY(${((-y * size) / 372).toFixed(2)}px) scale(${(1 / Math.sqrt(q)).toFixed(4)}, ${q.toFixed(4)})`;
      // The shadow stays on the ground: it tightens and fades as the ball rises.
      const lift = y / 60;
      const spread = 1 + Math.max(0, 1 - q) * 0.9;
      shadow.style.transform = `scale(${(spread / (1 + lift * 0.7)).toFixed(4)}, ${(1 / (1 + lift * 0.7)).toFixed(4)})`;
      shadow.style.opacity = (shade / (1 + lift * 1.4)).toFixed(3);
    },
    ...thinkingDots(stage, [...root.querySelectorAll<HTMLElement>("[data-dot]")]),
  };
}
