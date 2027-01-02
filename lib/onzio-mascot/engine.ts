// The motion engine both Onzio mascots share, from the Onzio website: damped springs, blinks, and a body that hops
// under gravity and squashes where it touches the ground. Plain DOM code with no React; hooks/useOnzioMascot.ts starts
// and stops it. Units are each picture's own (the ball's 372 box, the trophy's 1254 box) and seconds.

export class Spring {
  v = 0;
  t: number;
  constructor(public x: number, public k: number, public z: number) {
    this.t = x;
  }
  step(dt: number) {
    const damping = 2 * this.z * Math.sqrt(this.k);
    this.v += (-this.k * (this.x - this.t) - damping * this.v) * dt;
    this.x += this.v * dt;
  }
  snap(x = this.t) {
    this.x = this.t = x;
    this.v = 0;
  }
}

export const rad = (degrees: number) => (degrees * Math.PI) / 180;
export const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A blink's timing in ms: the top lid drops, rests shut, lifts. */
const BLINK = { quick: [75, 30, 140], slow: [260, 160, 380] } as const;

/** How shut the lids are (0 to 1) `t` ms into a blink, or -1 once it is over. */
function blinkCurve(t: number, slow: boolean, twice: boolean): number {
  const [down, rest, up] = slow ? BLINK.slow : BLINK.quick;
  const one = down + rest + up;
  const round = Math.floor(t / one);
  const at = t - round * one;
  if (round >= (twice ? 2 : 1)) return -1;
  if (at < down) return (at / down) ** 3;
  return at < down + rest ? 1 : (1 - (at - down - rest) / up) ** 3;
}

/** How a body hops: gravity, the crouch before take-off, the stretch in flight and the squash on landing. */
export type Phys = {
  g: number;
  crouchMs: number;
  crouch: number;
  launchKick: number;
  squashK: number;
  squashZ: number;
  stretchPerSpeed: number;
  maxStretch: number;
  squashPerImpact: number;
  restitution: number;
  reboundAbove: number;
  /** Hop heights are in the ball's units; this scales them to the body. */
  hopScale: number;
};

/** y is the height above the ground, q the squash (below 1 squashed, above 1 stretched). */
class Body {
  y = 0;
  vy = 0;
  q: Spring;
  private crouchUntil = 0;
  private launch = 0;
  constructor(private p: Phys) {
    this.q = new Spring(1, p.squashK, p.squashZ);
  }
  hop(height: number, now: number) {
    this.crouchUntil = now + this.p.crouchMs;
    this.launch = Math.sqrt(2 * this.p.g * height * this.p.hopScale);
    this.q.t = this.p.crouch;
  }
  get airborne(): boolean {
    return this.y > 0 || this.vy > 0;
  }
  /** Returns how fast it hit the ground in this step, or 0. */
  step(dt: number, now: number): number {
    const p = this.p;
    let impact = 0;
    if (this.launch && now >= this.crouchUntil) {
      this.vy = this.launch;
      this.launch = 0;
      this.q.t = 1;
      this.q.v += p.launchKick;
    }
    if (this.airborne) {
      this.vy -= p.g * dt;
      this.y += this.vy * dt;
      if (!this.launch) this.q.t = 1 + Math.min(p.maxStretch, Math.abs(this.vy) * p.stretchPerSpeed);
      if (this.y <= 0) {
        impact = -this.vy;
        this.y = 0;
        this.q.t = 1;
        this.q.v -= impact * p.squashPerImpact;
        this.vy = impact > p.reboundAbove ? impact * p.restitution : 0;
      }
    }
    this.q.step(dt);
    return impact;
  }
}

/**
 * The clamp applied to every look: the farthest safe gaze on the line from rest to the one asked for, pulled back 8%
 * so a quick move that overshoots stays safe too.
 */
export function gazeClamp({ LON0, LAT0, STEP, ROWS }: { LON0: number; LAT0: number; STEP: number; ROWS: readonly string[] }) {
  const safe = (lon: number, lat: number) => ROWS[Math.round((LAT0 - lat) / STEP)]?.[Math.round((lon - LON0) / STEP)] === "#";
  return (lon: number, lat: number): [number, number] => {
    if (safe(lon, lat) && safe(lon * 1.08, lat * 1.08)) return [lon, lat];
    let t = 1;
    while (t > 0 && !safe(lon * t, lat * t)) t -= 0.02;
    t = Math.max(0, t * 0.92);
    return [lon * t, lat * t];
  };
}

const GAZE = { dart: { k: 1300, z: 0.62 }, drift: { k: 120, z: 0.9 } } as const;
export type GazeMode = keyof typeof GAZE | "instant";

/** One eye, where the model puts it for the current gaze, in the picture's own units. */
export type EyePose = { x: number; y: number; w: number; h: number; tilt: number };

export type MascotModel = {
  phys: Phys;
  clamp: (lon: number, lat: number) => [number, number];
  eye: (index: 0 | 1, lon: number, lat: number) => EyePose;
  /** Moves the body and its shadows. `size` is the picture's width on screen, in px. */
  place: (pose: { y: number; q: number; shade: number; tip: number; size: number }) => void;
  /** Extra motion while it thinks, on top of the eyes. Called every frame. */
  think?: (thinking: boolean, now: number, size: number, face: MascotFace) => void;
  /** How long until it looks like itself again once it stops thinking now, in ms. */
  settlesIn?: (now: number) => number;
  /** It can tip onto the corner of its base and rock back. */
  rocks?: boolean;
};

export type MascotFace = {
  look: (lon: number, lat: number, mode?: GazeMode) => void;
  /** open: start shut and only lift the lid. */
  blink: (options?: { twice?: boolean; slow?: boolean; open?: boolean }) => void;
  /** The happy squint: the lower lids rise, so each eye shows only its rounded top. */
  squint: (on: boolean) => void;
  hop: (height: number) => void;
  nod: () => void;
  /** Tip onto a corner of the base, by about this many degrees, and rock to rest. Only the trophy does. */
  rock: (degrees: number) => void;
  /** Fade the ground shadow: 0 when the body is not standing on anything. */
  ground: (presence: number) => void;
  /** Returns how long, in ms, until other moves can start: after thinking, the ball first grows back from a dot. */
  setThinking: (thinking: boolean) => number;
};

/** Gravity's pull back over the corner it stands on, the speed each knock keeps, drag, when it counts as still, and how
    hard landing on a corner slaps it back towards level. */
const ROCK = { torque: 10, keep: 0.6, drag: 0.8, still: 0.15, slap: 0.0005 };

/** Starts one mascot inside `root` (the markup of components/onzio-mascot/OnzioMascot.tsx). Call `stop` to end it. */
export function startMascot(root: HTMLElement, model: MascotModel): { face: MascotFace; stop: () => void } {
  const parts = ([0, 1] as const).map((index) => ({
    group: root.querySelector<SVGGElement>(`[data-eye="${index}"]`)!,
    lid: root.querySelector<SVGPathElement>(`[data-lid="${index}"]`)!,
    pills: root.querySelectorAll<SVGRectElement>(`[data-pill="${index}"]`),
  }));
  const reduced = prefersReducedMotion();
  const body = new Body(model.phys);
  const lon = new Spring(0, GAZE.dart.k, GAZE.dart.z);
  const lat = new Spring(0, GAZE.dart.k, GAZE.dart.z);
  const smile = new Spring(0, 420, 0.62);
  const shade = new Spring(1, 90, 1);
  let tip = 0;
  let tipSpeed = 0;
  let blinkAt = -1;
  let blinkKind = { twice: false, slow: false };
  let thinking = false;
  let frame = 0;
  let last = performance.now();

  function draw(now: number) {
    let shut = blinkAt < 0 ? 0 : blinkCurve(now - blinkAt, blinkKind.slow, blinkKind.twice);
    if (shut < 0) {
      blinkAt = -1;
      shut = 0;
    }
    model.place({ y: body.y, q: body.q.x, shade: Math.max(0, Math.min(1, shade.x)), tip, size: root.clientWidth });
    // Moving eyes stretch a little along their path.
    const stretch = 1 + Math.min(0.07, Math.hypot(lon.v, lat.v) / 6000);
    const path = (Math.atan2(-lat.v, lon.v) * 180) / Math.PI;
    parts.forEach(({ group, lid, pills }, index) => {
      const { x, y, w, h, tilt } = model.eye(index as 0 | 1, lon.x, lat.x);
      group.setAttribute("transform", `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${path.toFixed(1)}) scale(${stretch.toFixed(3)} ${(1 / stretch).toFixed(3)}) rotate(${(-path).toFixed(1)}) rotate(${tilt.toFixed(2)})`);
      for (const pill of pills) {
        pill.setAttribute("x", (-w / 2).toFixed(2));
        pill.setAttribute("y", (-h / 2).toFixed(2));
        pill.setAttribute("width", w.toFixed(2));
        pill.setAttribute("height", h.toFixed(2));
        pill.setAttribute("rx", (w / 2).toFixed(2));
      }
      // The top lid drops for a blink; the lower lid rises in an arch for the smile. An open eye is never touched.
      const happy = Math.max(0, smile.x);
      const edge = w / 2 + 6;
      const top = (-h / 2 - 2) * (1 - shut * 0.93) + (h / 2) * shut * 0.93;
      const low = h / 2 + 2 - shut * 0.02 * h;
      const side = low - happy * 0.4 * h;
      const middle = low - happy * 0.92 * h;
      lid.setAttribute("d", `M${-edge} ${top.toFixed(2)}L${edge} ${top.toFixed(2)}L${edge} ${side.toFixed(2)}Q0 ${middle.toFixed(2)} ${-edge} ${side.toFixed(2)}Z`);
    });
  }

  function rockStep(dt: number, impact: number) {
    if (!model.rocks) return;
    if (impact && Math.abs(tip) > 0.005) tipSpeed = tipSpeed * 0.5 - Math.sign(tip) * impact * ROCK.slap;
    // In the air nothing pulls it back.
    if (body.airborne) {
      tip += tipSpeed * dt;
      return;
    }
    if (Math.abs(tip) < 1e-5 && Math.abs(tipSpeed) < 1e-4) return;
    const before = tip;
    tipSpeed += (-Math.sign(tip || tipSpeed) * ROCK.torque - ROCK.drag * tipSpeed) * dt;
    tip += tipSpeed * dt;
    // Crossing level, it lands on the other corner, and the knock costs speed.
    if (before !== 0 && Math.sign(tip) !== Math.sign(before)) {
      tipSpeed *= ROCK.keep;
      if (Math.abs(tipSpeed) < ROCK.still) tip = tipSpeed = 0;
    }
  }

  function tick(now: number) {
    let left = Math.min(0.05, (now - last) / 1000);
    last = now;
    // Small fixed steps keep the stiff eye springs stable.
    while (left > 0) {
      const dt = Math.min(0.004, left);
      left -= dt;
      for (const spring of [lon, lat, smile, shade]) spring.step(dt);
      rockStep(dt, body.step(dt, now));
    }
    model.think?.(thinking, now, root.clientWidth, face);
    draw(now);
    frame = requestAnimationFrame(tick);
  }

  /** With reduced motion nothing moves and there is no loop: only the smile shows, at once. */
  function still() {
    if (!reduced) return;
    for (const spring of [lon, lat, smile, shade]) spring.snap();
    draw(performance.now());
  }

  const face: MascotFace = {
    look(toLon, toLat, mode = "dart") {
      // A jump to a new spot is motion too, so with reduced motion the eyes stay where they are.
      if (reduced) return;
      const [x, y] = model.clamp(toLon, toLat);
      if (mode === "instant") {
        lon.snap(x);
        lat.snap(y);
      } else {
        for (const spring of [lon, lat]) Object.assign(spring, GAZE[mode]);
        lon.t = x;
        lat.t = y;
      }
    },
    blink({ twice = false, slow = false, open = false } = {}) {
      if (reduced) return;
      blinkKind = { twice, slow };
      blinkAt = performance.now() - (open ? (slow ? 420 : 105) : 0);
    },
    squint(on) {
      smile.t = on ? 1 : 0;
      still();
    },
    hop(height) {
      if (!reduced) body.hop(height, performance.now());
    },
    nod() {
      if (!reduced) body.q.v -= 2.4;
    },
    rock(degrees) {
      if (!reduced && model.rocks) tipSpeed += Math.sign(degrees) * Math.sqrt(2 * ROCK.torque * Math.abs(rad(degrees)));
    },
    ground(presence) {
      shade.t = presence;
    },
    setThinking(on) {
      thinking = on;
      return on || reduced ? 0 : (model.settlesIn?.(performance.now()) ?? 0);
    },
  };

  draw(last);
  if (!reduced) frame = requestAnimationFrame(tick);
  return { face, stop: () => cancelAnimationFrame(frame) };
}
