import { notFound } from "next/navigation";
import { AssistantScreen } from "@/components/admin/signups/assistant/AssistantScreen";
import { SignupsLoadError } from "@/components/admin/signups/forms/SignupsLoadError";
import { canSeeSignupsAssistant, LEAGUE_FLAG } from "@/lib/admin-route-manifest";
import { loadSignupsAdminPage } from "@/lib/admin-tab-page";
import { listForms, type FormSummary } from "@/lib/signups/forms-service";

export const dynamic = "force-dynamic";

// The Onzio assistant. Answers 404 until the club's admin_flags.signups_assistant switch is on, as its routes do.
export default async function SignupsAssistantPage() {
  const { supabase, club, portal, access, canEdit, userId } = await loadSignupsAdminPage();
  if (!canSeeSignupsAssistant(access)) notFound();
  let forms: FormSummary[];
  try {
    forms = await listForms(supabase, club.id);
  } catch {
    return <SignupsLoadError what="your forms" />;
  }
  return (
    <AssistantScreen
      hasForms={forms.some((form) => !form.archived)}
      canEdit={canEdit}
      userId={userId}
      timeZone={portal.timeZone}
      mascot={portal.flags[LEAGUE_FLAG] === true ? "trophy" : "ball"}
    />
  );
}
