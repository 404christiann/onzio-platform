"use client";

import { useId, useRef } from "react";

import { useOnzioMascot } from "@/hooks/useOnzioMascot";
import { BALL } from "@/lib/onzio-mascot/ball";
import type { MascotKind, MascotMood } from "@/lib/onzio-mascot/moods";

import ballPicture from "./ball.webp";
import ballShadow from "./ball-shadow.webp";
import styles from "./OnzioMascot.module.css";
import trophyPicture from "./trophy.webp";
import trophyAmbient from "./trophy-ambient.webp";
import trophyContact from "./trophy-contact.webp";

/** The trophy's eyes, from top to bottom, and the slight shade down both sides. */
const TROPHY_INK = [[0, "#333333"], [0.25, "#303030"], [0.5, "#2a2a2a"], [0.75, "#212121"], [1, "#181818"]] as const;
const TROPHY_SIDES = [[0, 0.14], [0.2, 0.04], [0.5, 0], [0.8, 0.04], [1, 0.14]] as const;

/** The eyes, drawn over the picture. The engine sets every shape before the first paint it makes. */
function Eyes({ kind }: { kind: MascotKind }) {
  const id = useId().replace(/:/g, "");
  const box = kind === "trophy" ? 1254 : 372;
  return (
    <svg className={styles.layer} viewBox={`0 0 ${box} ${box}`}>
      {kind === "trophy" && (
        <defs>
          <linearGradient id={`${id}-ink`} x1="0" y1="0" x2="0" y2="1">
            {TROPHY_INK.map(([offset, color]) => <stop key={offset} offset={offset} stopColor={color} />)}
          </linearGradient>
          <linearGradient id={`${id}-sides`}>
            {TROPHY_SIDES.map(([offset, opacity]) => <stop key={offset} offset={offset} stopColor="#000" stopOpacity={opacity} />)}
          </linearGradient>
        </defs>
      )}
      {[0, 1].map((index) => (
        <g key={index} data-eye={index}>
          <clipPath id={`${id}-lid-${index}`}><path data-lid={index} /></clipPath>
          <g clipPath={`url(#${id}-lid-${index})`}>
            <rect data-pill={index} fill={kind === "trophy" ? `url(#${id}-ink)` : "#1b1b1b"} />
            {kind === "trophy" && <rect data-pill={index} fill={`url(#${id}-sides)`} />}
          </g>
        </g>
      ))}
    </svg>
  );
}

/**
 * Onzio's mascot, from the website: the soccer ball for clubs, the trophy for leagues. It fills its parent, which sets
 * the size. Decoration only: whatever it expresses is also said in words next to it.
 */
export function OnzioMascot({ kind, mood }: { kind: MascotKind; mood: MascotMood }) {
  const root = useRef<HTMLSpanElement>(null);
  useOnzioMascot(root, kind, mood);
  const picture = (source: { src: string }, className: string, data?: Record<`data-${string}`, string>) => (
    <span className={`${styles.layer} ${styles.picture} ${className}`} style={{ backgroundImage: `url(${source.src})` }} {...data} />
  );
  return (
    <span ref={root} key={kind} className={styles.mascot} data-mascot={kind} data-mood={mood} aria-hidden="true">
      {kind === "trophy" ? (
        <>
          {picture(trophyAmbient, styles.trophyAmbient, { "data-shadow": "" })}
          {picture(trophyContact, styles.trophyContact, { "data-contact": "" })}
          <span className={`${styles.layer} ${styles.trophyBody}`} data-body="">
            {picture(trophyPicture, "")}
            <Eyes kind="trophy" />
          </span>
        </>
      ) : (
        <>
          <span className={styles.dot} data-dot="" />
          <span className={styles.dot} data-dot="" />
          <span className={styles.layer} data-stage="" style={{ transformOrigin: `${(BALL.x / 3.72).toFixed(2)}% ${(BALL.y / 3.72).toFixed(2)}%` }}>
            {picture(ballShadow, styles.ballShadow, { "data-shadow": "" })}
            <span className={`${styles.layer} ${styles.ballBody}`} data-body="">
              {picture(ballPicture, "")}
              <Eyes kind="ball" />
            </span>
          </span>
        </>
      )}
    </span>
  );
}
