import { SignupsLoadError } from "@/components/admin/signups/forms/SignupsLoadError";
import { SignupsResponsesView } from "@/components/admin/signups/responses/SignupsResponsesView";
import { loadSignupsAdminPage } from "@/lib/admin-tab-page";
import { listForms } from "@/lib/signups/forms-service";
import { signupListFiltersFromSearchParams, signupListQueryString } from "@/lib/signups/responses-schema";
import { listSignupResponses } from "@/lib/signups/responses-service";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function SignupsResponsesPage({ searchParams }: { searchParams: SearchParams }) {
  const { supabase, club, canEdit, portal } = await loadSignupsAdminPage();
  const filters = signupListFiltersFromSearchParams(await searchParams);
  let data;
  try {
    const [page, forms] = await Promise.all([
      listSignupResponses(supabase, club.id, filters),
      listForms(supabase, club.id),
    ]);
    data = { page, forms: forms.map((form) => ({ id: form.id, title: form.title })) };
  } catch {
    return <SignupsLoadError what="your sign-ups" />;
  }
  // Keyed by the filters: each filter change starts the screen from the URL it navigated to.
  return (
    <SignupsResponsesView
      key={signupListQueryString(filters)}
      page={data.page}
      filters={filters}
      forms={data.forms}
      canEdit={canEdit}
      timeZone={portal.timeZone}
    />
  );
}
