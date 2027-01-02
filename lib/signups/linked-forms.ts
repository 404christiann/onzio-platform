import { openLinkedForm, type LinkedForm, type LinkedFormNotOpen, type LinkedSignupForm } from "@/lib/sign-up-state";
import { formAvailability, type FormAvailability } from "@/lib/signups/form-dates";
import type { EditorSignupForms, SignupFormOption } from "@/lib/signups/linked-form-choices";
import { signupPublicErrorFromDatabase } from "@/lib/signups/public-contracts";
import type { createClient } from "@/lib/supabase-server";

// Sign-up forms as programs and tryouts use them. The caller's client decides what can be read: the
// public pages come through lib/signup-public-service.ts, the editors with the signed-in owner's own
// client, so row-level security applies there.

type Onzio = Pick<ReturnType<Awaited<ReturnType<typeof createClient>>["schema"]>, "from">;
type QueryResult = { data: unknown; error: { code?: string; message?: string } | null; count?: number | null };

type FormRow = {
  id: string;
  slug: string;
  title: string;
  status: "draft" | "open" | "closed";
  archived_at: string | null;
  capacity: number | null;
  collect_payment: boolean;
  opens_at: string | null;
  closes_at: string | null;
};

const FORM_COLUMNS = "id,slug,title,status,archived_at,capacity,collect_payment,opens_at,closes_at";
const EDITOR_FORM_LIMIT = 500;

function rows<T>(result: QueryResult): T[] {
  if (result.error) throw signupPublicErrorFromDatabase(result.error);
  return Array.isArray(result.data) ? (result.data as T[]) : [];
}

function availabilityOf(form: FormRow): FormAvailability {
  return formAvailability({
    status: form.status,
    archived: form.archived_at !== null,
    opensAt: form.opens_at,
    closesAt: form.closes_at,
  });
}

/** Confirmed spots plus authorize-first holds, as onzio_private.form_spots_taken counts them. */
export async function countSpotsTaken(onzio: Onzio, clubId: string, formId: string): Promise<number> {
  const result = (await onzio
    .from("signup_list")
    .select("signup_id", { count: "exact", head: true })
    .eq("club_id", clubId)
    .eq("form_id", formId)
    .is("cancelled_at", null)
    .or("spot_confirmed.is.true,has_active_hold.is.true")) as QueryResult;
  if (result.error) throw signupPublicErrorFromDatabase(result.error);
  return result.count ?? 0;
}

async function summarize(onzio: Onzio, clubId: string, forms: readonly FormRow[]): Promise<Map<string, LinkedForm>> {
  const availability = new Map(forms.map((form) => [form.id, availabilityOf(form)]));
  const shown = forms.filter((form) => ["open", "scheduled"].includes(availability.get(form.id)!));
  const paid = shown.filter((form) => form.collect_payment).map((form) => form.id);
  const [prices, taken] = await Promise.all([
    paid.length === 0
      ? []
      : onzio
          .from("form_prices")
          .select("form_id,amount_cents")
          .eq("club_id", clubId)
          .in("form_id", paid)
          .eq("active", true)
          .then((result) => rows<{ form_id: string; amount_cents: number }>(result as QueryResult)),
    Promise.all(shown.map((form) => (form.capacity === null ? 0 : countSpotsTaken(onzio, clubId, form.id)))),
  ]);
  const linked = new Map<string, LinkedForm>();
  shown.forEach((form, index) => {
    const open: LinkedSignupForm = {
      id: form.id,
      slug: form.slug,
      amountsCents: prices.filter((price) => price.form_id === form.id).map((price) => price.amount_cents),
      full: form.capacity !== null && taken[index] >= form.capacity,
    };
    const waits = availability.get(form.id) === "scheduled" && form.opens_at;
    linked.set(form.id, waits ? { id: form.id, state: "scheduled", opensAt: waits, onceOpen: open } : open);
  });
  for (const form of forms) {
    if (!linked.has(form.id) && availability.get(form.id) !== "draft") linked.set(form.id, { id: form.id, state: "closed" });
  }
  return linked;
}

/**
 * What the pages need to know about the forms among `formIds`: the open ones in full, the ones waiting for
 * their open date with that date, and for the rest only that they are closed. A draft or another club's form is left out.
 */
export async function readLinkedSignupForms(
  onzio: Onzio,
  clubId: string,
  formIds: readonly string[],
): Promise<Map<string, LinkedForm>> {
  const forms = rows<FormRow>(
    (await onzio.from("forms").select(FORM_COLUMNS).eq("club_id", clubId).in("id", [...formIds])) as QueryResult,
  );
  return summarize(onzio, clubId, forms);
}

/** Every form the Programs and Tryouts editors can link, and what their previews show of each. */
export async function loadEditorSignupForms(onzio: Onzio, clubId: string): Promise<EditorSignupForms> {
  const forms = rows<FormRow>(
    (await onzio
      .from("forms")
      .select(FORM_COLUMNS)
      .eq("club_id", clubId)
      .order("title", { ascending: true })
      .limit(EDITOR_FORM_LIMIT)) as QueryResult,
  );
  const open: Record<string, LinkedSignupForm> = {};
  const notOpen: Record<string, LinkedFormNotOpen> = {};
  for (const [id, form] of await summarize(onzio, clubId, forms)) {
    const openForm = openLinkedForm(form);
    if (openForm) open[id] = openForm;
    else if ("state" in form) notOpen[id] = form;
  }
  return {
    open,
    notOpen,
    options: forms.map((form): SignupFormOption => {
      const availability = availabilityOf(form);
      return { id: form.id, title: form.title, status: availability === "closed_by_date" ? "closed" : availability };
    }),
  };
}
