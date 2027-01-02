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

/** The eyes, drawn over the picture. The engine sets every shape before the first paint it makes. */
function Eyes({ box, ink }: { box: number; ink: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg className={styles.layer} viewBox={`0 0 ${box} ${box}`}>
      {[0, 1].map((index) => (
        <g key={index} data-eye={index}>
          <clipPath id={`${id}-lid-${index}`}><path data-lid={index} /></clipPath>
          <rect data-pill={index} fill={ink} clipPath={`url(#${id}-lid-${index})`} />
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
            <Eyes box={1254} ink="#262626" />
          </span>
        </>
      ) : (
        <>
          {picture(ballShadow, styles.ballShadow, { "data-shadow": "" })}
          <span className={styles.dot} data-dot="" />
          <span className={styles.dot} data-dot="" />
          <span className={`${styles.layer} ${styles.ballStage}`} data-stage="" style={{ transformOrigin: `${(BALL.x / 3.72).toFixed(2)}% ${(BALL.y / 3.72).toFixed(2)}%` }}>
            <span className={`${styles.layer} ${styles.ballBody}`} data-body="">
              {picture(ballPicture, "")}
              <Eyes box={372} ink="#1b1b1b" />
            </span>
          </span>
        </>
      )}
    </span>
  );
}
