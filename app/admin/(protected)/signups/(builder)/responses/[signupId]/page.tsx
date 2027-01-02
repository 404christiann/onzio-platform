import Link from "next/link";
import { notFound } from "next/navigation";
import { SignupsLoadError } from "@/components/admin/signups/forms/SignupsLoadError";
import { SignupDetailPanel } from "@/components/admin/signups/responses/SignupDetailPanel";
import { loadSignupsAdminPage } from "@/lib/admin-tab-page";
import { isUuid } from "@/lib/signups/admin-auth";
import { getSignupResponseDetail } from "@/lib/signups/responses-service";

export const dynamic = "force-dynamic";

export default async function SignupResponsePage({ params }: { params: Promise<{ signupId: string }> }) {
  const { supabase, club, canEdit, portal } = await loadSignupsAdminPage();
  const { signupId } = await params;
  if (!isUuid(signupId)) notFound();
  let detail;
  try {
    detail = await getSignupResponseDetail(supabase, club.id, signupId.toLowerCase());
  } catch {
    return <SignupsLoadError what="this sign-up" />;
  }
  if (!detail) notFound();
  return (
    <div className="flex flex-col gap-4">
      <Link href="/admin/signups/responses" className="w-fit text-sm font-medium text-primary underline-offset-4 hover:underline">
        ← All sign-ups
      </Link>
      <SignupDetailPanel key={detail.signup.signup_id} initial={detail} canEdit={canEdit} timeZone={portal.timeZone} />
    </div>
  );
}
