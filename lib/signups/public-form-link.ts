import type { FormAvailability } from "./form-dates";
import type { FormStatus } from "./forms-schema";

// Where families open a sign-up form on the club's public site. Pure module: the admin forms list
// (server) and form builder (client) both import it, so it reads no env and uses no browser globals.

/** Relative public path of a sign-up form on the club's public site. */
export function publicSignupFormPath(formSlug: string): string {
  return `/signup/${encodeURIComponent(formSlug)}`;
}

/** Absolute public URL: origin (trailing slash trimmed) + path. */
export function publicSignupFormUrl(publicOrigin: string, formSlug: string): string {
  return `${publicOrigin.replace(/\/+$/, "")}${publicSignupFormPath(formSlug)}`;
}

/**
 * True only when the link is worth sharing: the form is open and not archived, or opens on a later day, which its
 * page says. Past its close date it is not, whatever the stored status.
 */
export function isPublicFormLinkLive(form: { status: FormStatus; archived: boolean; availability?: FormAvailability }): boolean {
  return form.status === "open" && !form.archived && form.availability !== "closed_by_date";
}

/** Result of the last copy attempt, tagged with the URL it was for. */
export type CopyFeedback = { status: "copied" | "failed"; url: string };

/** Feedback to show for `url`: a result recorded for a different (older) URL reads as "idle". */
export function copyFeedbackFor(state: CopyFeedback | null, url: string): "idle" | "copied" | "failed" {
  return state !== null && state.url === url ? state.status : "idle";
}
