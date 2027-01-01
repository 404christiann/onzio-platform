import { SIGNUPS_V2_FLAG } from "@/lib/admin-route-manifest";
import type { LinkedForm, LinkedFormNotOpen, LinkedSignupForm } from "@/lib/sign-up-state";
import type { DBSignupForm } from "@/lib/db-types";

// The sign-up form choice in the Programs and Tryouts editors. Pure module, shared by the server
// routes that load it (lib/signups/linked-forms.ts) and the editors.

export type SignupFormOption = Pick<DBSignupForm, "id" | "title"> & {
  status: "draft" | "scheduled" | "open" | "closed" | "archived";
};

export type EditorSignupForms = {
  /** Open forms by id, for the preview. */
  open: Record<string, LinkedSignupForm>;
  /** Closed forms and ones waiting for their open date, for the preview. A page from before these were sent has none. */
  notOpen?: Record<string, LinkedFormNotOpen>;
  options: SignupFormOption[];
};

/** What the preview shows of the linked form, as the public page would. */
export function previewLinkedForm(forms: EditorSignupForms | undefined, formId: string | null | undefined): LinkedForm | undefined {
  return formId ? forms?.open[formId] ?? forms?.notOpen?.[formId] : undefined;
}

/**
 * Only a club using Sign-ups has forms to pick. A form that is already linked still shows, so it can be
 * removed after the club's switch is turned off.
 */
export function offersSignupFormChoice(flags: Readonly<Record<string, boolean>>, linkedFormId: string | null): boolean {
  return flags[SIGNUPS_V2_FLAG] === true || Boolean(linkedFormId);
}

/** What the select lists. An archived form shows only while it is the linked one. */
export function signupFormChoices(
  options: readonly SignupFormOption[],
  linkedFormId: string | null,
): { id: string; label: string }[] {
  return options
    .filter((option) => option.status !== "archived" || option.id === linkedFormId)
    .map((option) => ({ id: option.id, label: `${option.title} (${option.status})` }));
}
