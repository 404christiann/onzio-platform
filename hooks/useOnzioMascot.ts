"use client";

import { useEffect, useRef, type RefObject } from "react";

import { ballModel } from "@/lib/onzio-mascot/ball";
import { startMascot, type MascotFace } from "@/lib/onzio-mascot/engine";
import { playMood, type MascotKind, type MascotMood } from "@/lib/onzio-mascot/moods";
import { trophyModel } from "@/lib/onzio-mascot/trophy";

/** Brings the mascot's markup inside `root` to life and plays `mood`, again whenever it changes. */
export function useOnzioMascot(root: RefObject<HTMLElement | null>, kind: MascotKind, mood: MascotMood): void {
  const face = useRef<MascotFace | null>(null);

  useEffect(() => {
    if (!root.current) return;
    const mascot = startMascot(root.current, kind === "trophy" ? trophyModel(root.current) : ballModel(root.current));
    face.current = mascot.face;
    return () => {
      face.current = null;
      mascot.stop();
    };
  }, [root, kind]);

  useEffect(() => {
    if (!face.current) return;
    return playMood(face.current, kind, mood);
  }, [kind, mood]);
}
