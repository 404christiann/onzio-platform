"use client";

import { useId, useState } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { copyFeedbackFor, type CopyFeedback } from "@/lib/signups/public-form-link";

const inputClass =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** Copy and open actions for a live sign-up form's public link (same copy pattern as waiver links). */
export function PublicFormLinkActions({
  url,
  showUrl = true,
  compact = false,
}: {
  /** Absolute public URL. */
  url: string;
  /** List rows: false (the path is already in the row); editor card: true. */
  showUrl?: boolean;
  /** List rows use the small button size. */
  compact?: boolean;
}) {
  const linkId = useId();
  const [copyState, setCopyState] = useState<CopyFeedback | null>(null);
  const effectiveState = copyFeedbackFor(copyState, url);
  const size = compact ? "sm" : "default";

  async function copyLink() {
    const copiedUrl = url;
    try {
      await navigator.clipboard.writeText(copiedUrl);
      setCopyState({ status: "copied", url: copiedUrl });
    } catch {
      setCopyState({ status: "failed", url: copiedUrl });
    }
  }

  return (
    <div className="grid gap-2" data-signups-public-link-actions="">
      <div className="flex flex-wrap items-center gap-2">
        {showUrl && (
          <input
            id={linkId}
            readOnly
            aria-label="Public link"
            className={`${inputClass} min-w-0 flex-1 basis-56 font-mono text-xs`}
            value={url}
            onFocus={(event) => event.currentTarget.select()}
          />
        )}
        <Button type="button" variant="outline" size={size} onClick={() => void copyLink()}>
          {effectiveState === "copied" ? "Copied" : "Copy public link"}
        </Button>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Open public form (opens in a new tab)"
          className={buttonVariants({ variant: "outline", size })}
        >
          Open public form
        </a>
      </div>
      {effectiveState === "failed" && (
        <p className="text-sm text-destructive">
          {showUrl
            ? "Copy failed. Select the link and copy it manually."
            : "Copy failed. Open the public form and copy its address."}
        </p>
      )}
      <span role="status" className="sr-only">
        {effectiveState === "copied" ? "Public link copied" : ""}
      </span>
    </div>
  );
}
