import { rad, type MascotModel } from "./engine";
import { clampTrophyGaze } from "./safe-gaze";

// The trophy, Onzio's mascot for leagues. Built like the ball: the artwork's own look, with only motion added. Its eyes
// ride around the cup, and while it thinks it looks up and rocks on its base.

/** The cup, round about x = axis: its radius at each height follows the artwork's outline. The eyes sit on it. */
const CUP = { axis: 626.72, y: 385.723, turn: 13.7703, w: 61.8248, h: 138.5878, lean: 2.5364 };
const radius = (y: number) => -0.000663087 * (y - CUP.y) ** 2 - 0.186097 * (y - CUP.y) + 290.98141;
const slope = (y: number) => 2 * -0.000663087 * (y - CUP.y) - 0.186097;
/** The middle of the base on the ground, and how far its corners are from there. */
const CONTACT = { x: 626.5, y: 1184 };
const CORNER = 252;
const BOX = 1254;
/** While it thinks, it tips onto one corner and then the other, this far apart. */
const ROCK_EVERY_MS = 1300;
/** A rock is over by then. A hop waits for it, or the trophy would keep turning in the air. */
const ROCK_LASTS_MS = 500;

export function trophyModel(root: HTMLElement): MascotModel {
  const body = root.querySelector<HTMLElement>("[data-body]")!;
  const contact = root.querySelector<HTMLElement>("[data-contact]")!;
  const shadow = root.querySelector<HTMLElement>("[data-shadow]")!;
  let wasThinking = false;
  let rockAt = 0;
  let levelAt = 0;
  let side = 1;
  return {
    phys: {
      g: 9700, crouchMs: 120, crouch: 0.93, launchKick: 1.2, squashK: 700, squashZ: 0.45, stretchPerSpeed: 0.00003,
      maxStretch: 0.05, squashPerImpact: 0.00315, restitution: 0.18, reboundAbove: 1080, hopScale: 1130 / 245,
    },
    rocks: true,
    settlesIn: (now) => Math.max(0, levelAt - now),
    clamp: clampTrophyGaze,
    eye(index, gazeLon, gazeLat) {
      const way = index === 0 ? -1 : 1;
      const turn = rad(way * CUP.turn + gazeLon);
      const y = CUP.y - 280 * Math.sin(rad(gazeLat));
      return {
        x: CUP.axis + radius(y) * Math.sin(turn),
        y,
        w: Math.max(0, CUP.w * Math.cos(turn)),
        h: CUP.h / Math.sqrt(1 + (slope(y) * Math.cos(turn)) ** 2),
        tilt: (-Math.atan(slope(y) * Math.sin(turn)) * 180) / Math.PI - way * CUP.lean,
      };
    },
    place({ y, q, shade, tip, size }) {
      // Squash about the base, turn about the corner it stands on, then lift: one matrix.
      const px = size / BOX;
      const wide = 1 / Math.sqrt(q);
      const [cos, sin] = [Math.cos(tip), Math.sin(tip)];
      const pivot = CONTACT.x + Math.sign(tip) * CORNER;
      const ox = CONTACT.x * (1 - wide);
      const oy = CONTACT.y * (1 - q);
      const dx = cos * ox - sin * oy + pivot - (cos * pivot - sin * CONTACT.y);
      const dy = sin * ox + cos * oy + CONTACT.y - (sin * pivot + cos * CONTACT.y) - y;
      body.style.transform = `matrix(${[cos * wide, sin * wide, -sin * q, cos * q].map((n) => n.toFixed(5)).join(",")},${(dx * px).toFixed(2)},${(dy * px).toFixed(2)})`;
      const spread = 1 + Math.max(0, 1 - q) * 0.9;
      const gather = Math.min(0.55, Math.abs(tip) * 5);
      contact.style.transform = `translateX(${(Math.sign(tip) * CORNER * gather * px).toFixed(2)}px) scale(${((spread * (1 - gather)) / (1 + y / 400)).toFixed(4)}, ${(1 / (1 + y / 400)).toFixed(4)})`;
      contact.style.opacity = (shade / (1 + (y / 20) ** 2)).toFixed(3);
      const lift = y / 260;
      shadow.style.transform = `scale(${(spread / (1 + lift * 0.6)).toFixed(4)}, ${(1 / (1 + lift * 0.6)).toFixed(4)})`;
      shadow.style.opacity = (shade / (1 + lift * 1.2)).toFixed(3);
    },
    think(thinking, now, _size, face) {
      if (thinking && !wasThinking) {
        face.look(12, 28, "drift");
        face.blink({ slow: true });
        rockAt = now + ROCK_EVERY_MS;
      } else if (thinking && now >= rockAt) {
        face.rock(3 * side);
        side = -side;
        levelAt = now + ROCK_LASTS_MS;
        rockAt = now + ROCK_EVERY_MS;
      }
      wasThinking = thinking;
    },
  };
}
