import type { LinkedSignupForm } from "@/lib/sign-up-state";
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

async function summarize(onzio: Onzio, clubId: string, forms: readonly FormRow[]): Promise<Map<string, LinkedSignupForm>> {
  const open = forms.filter((form) => availabilityOf(form) === "open");
  const paid = open.filter((form) => form.collect_payment).map((form) => form.id);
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
    Promise.all(open.map((form) => (form.capacity === null ? 0 : countSpotsTaken(onzio, clubId, form.id)))),
  ]);
  return new Map(
    open.map((form, index) => [
      form.id,
      {
        id: form.id,
        slug: form.slug,
        amountsCents: prices.filter((price) => price.form_id === form.id).map((price) => price.amount_cents),
        full: form.capacity !== null && taken[index] >= form.capacity,
      },
    ]),
  );
}

/**
 * The forms among `formIds` that take sign-ups today; a draft, closed, archived or other club's form is left out,
 * and so is one before its open date or past its close date.
 */
export async function readLinkedSignupForms(
  onzio: Onzio,
  clubId: string,
  formIds: readonly string[],
): Promise<Map<string, LinkedSignupForm>> {
  const forms = rows<FormRow>(
    (await onzio.from("forms").select(FORM_COLUMNS).eq("club_id", clubId).in("id", [...formIds])) as QueryResult,
  );
  return summarize(onzio, clubId, forms);
}

/** Every form the Programs and Tryouts editors can link, and the open ones for their previews. */
export async function loadEditorSignupForms(onzio: Onzio, clubId: string): Promise<EditorSignupForms> {
  const forms = rows<FormRow>(
    (await onzio
      .from("forms")
      .select(FORM_COLUMNS)
      .eq("club_id", clubId)
      .order("title", { ascending: true })
      .limit(EDITOR_FORM_LIMIT)) as QueryResult,
  );
  return {
    open: Object.fromEntries(await summarize(onzio, clubId, forms)),
    options: forms.map((form): SignupFormOption => {
      const availability = availabilityOf(form);
      return { id: form.id, title: form.title, status: availability === "closed_by_date" ? "closed" : availability };
    }),
  };
}
