"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useHomepagePreview } from "@/lib/homepage-editor/preview-context";
import ResilientNativeImage from "@/components/ResilientNativeImage";
import { bunnyVideoMp4Url } from "@/lib/bunny-video";

type Props = {
  guid: string;
  posterSrc: string;
  alt: string;
  className?: string;
  style?: CSSProperties;
  /** Fires when a video frame or the static poster can be displayed. */
  onVisualReady?: () => void;
  /** Keep a visible poster over the video until playback actually begins. */
  showPosterUntilPlaying?: boolean;
  /** The poster is the page's LCP image: fetch it at high priority. */
  priority?: boolean;
};

/**
 * Autoplay/muted/loop background video backed by Bunny Stream, following
 * this codebase's `ResilientNativeImage`/`ImageFallback` convention: if
 * Bunny playback ever fails (network error, unsupported source, blocked
 * request), it falls back to rendering the same poster image as a static
 * native image element instead of showing a broken player.
 */
export default function ResilientBunnyVideo({
  guid,
  posterSrc,
  alt,
  className,
  style,
  onVisualReady,
  showPosterUntilPlaying = false,
  priority = false,
}: Props) {
  const preview = useHomepagePreview();
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update(); query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const editing = preview !== null && (!preview.playback || reducedMotion);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const readyRef = useRef(false);
  const markVisualReady = () => {
    if (readyRef.current) return;
    readyRef.current = true;
    onVisualReady?.();
  };

  // When server-rendered (the Diverse City hero), the poster can finish loading, or the video start playing, before
  // React attaches onLoad/onPlaying. Catch up once on mount so the hero loader does not sit out the 10s budget.
  useEffect(() => {
    const video = videoRef.current;
    if (video && !video.paused && video.readyState >= 3) {
      setPlaying(true);
      markVisualReady();
    } else if (video && !showPosterUntilPlaying && video.readyState >= 2) {
      markVisualReady();
    }
    if (frameRef.current?.querySelector("img")?.complete) markVisualReady();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The `autoPlay` attribute alone is not reliably honored when the element
  // mounts client-side (most of these sections render with `ssr: false`): the video
  // buffered fully but sat paused on its poster frame, which is exactly the
  // "hero renders a static photo" symptom seen in local dev. Kick playback
  // explicitly, the same way the sales mockup's Hero does — set muted before
  // play() so autoplay policy allows it, and retry once on first touch for
  // mobile browsers that defer autoplay until user interaction.
  useEffect(() => {
    if (editing || failed) return;
    const video = videoRef.current;
    if (!video) return;
    const play = () => {
      video.muted = true;
      video.play().catch((error: unknown) => {
        // Autoplay can be denied on mobile even for a muted video. In that
        // case use the poster instead of leaving the hero veiled indefinitely.
        if (error instanceof DOMException && error.name === "NotAllowedError") {
          setFailed(true);
        }
      });
    };
    play();
    document.addEventListener("touchstart", play, { once: true });
    return () => document.removeEventListener("touchstart", play);
  }, [failed, editing]);

  useEffect(() => {
    if (!onVisualReady || editing || (showPosterUntilPlaying ? playing : readyRef.current)) return;
    // A stalled network request may never emit loadeddata or error. Stop
    // waiting after this budget; poster-first heroes already show the image, so clear the loader too.
    // `failed` is deliberately neither a condition nor a dep: after an autoplay denial or video error the poster
    // request can still hang, so the same clock (not a restarted one) must keep running to clear the loader.
    const timeout = window.setTimeout(() => {
      setFailed(true);
      markVisualReady();
    }, 10_000);
    return () => window.clearTimeout(timeout);
  }, [onVisualReady, editing, playing, showPosterUntilPlaying]); // eslint-disable-line react-hooks/exhaustive-deps

  const video = !editing && !failed ? (
    <video
      ref={videoRef}
      autoPlay
      muted
      loop
      playsInline
      preload="auto"
      poster={posterSrc}
      aria-label={alt}
      className={showPosterUntilPlaying ? `${className ?? ""} absolute inset-0` : className}
      style={style}
      onLoadedData={showPosterUntilPlaying ? undefined : markVisualReady}
      onPlaying={() => {
        if (showPosterUntilPlaying) setPlaying(true);
        markVisualReady();
      }}
      onError={() => setFailed(true)}
    >
      <source src={bunnyVideoMp4Url(guid)} type="video/mp4" />
    </video>
  ) : null;

  if (showPosterUntilPlaying) {
    return (
      <div ref={frameRef} className="relative h-full w-full">
        {video}
        {(!playing || editing || failed) && (
          <ResilientNativeImage
            src={posterSrc}
            alt={alt}
            className={`${className ?? ""} absolute inset-0`}
            style={style}
            fetchPriority={priority ? "high" : undefined}
            onLoad={markVisualReady}
            onError={markVisualReady}
          />
        )}
      </div>
    );
  }

  if (editing || failed) {
    return (
      <ResilientNativeImage
        src={posterSrc}
        alt={alt}
        className={className}
        style={style}
        fetchPriority={priority ? "high" : undefined}
        onLoad={markVisualReady}
        onError={markVisualReady}
      />
    );
  }

  return video;
}
