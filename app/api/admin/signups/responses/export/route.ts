import { requireSignupsAdminAuthorization, signupsFailure } from "@/lib/signups/admin-auth";
import { buildSignupsCsv, signupsCsvFilename } from "@/lib/signups/csv-export";
import { parseSignupListQuery } from "@/lib/signups/responses-schema";
import { listSignupRowsForExport } from "@/lib/signups/responses-service";

export const dynamic = "force-dynamic";

// GET: the sign-ups matching the list filters as CSV, at most 5,000 rows. When more matched, the
// file holds the first 5,000 in list order and X-Export-Truncated says so.

export async function GET(request: Request) {
  const auth = await requireSignupsAdminAuthorization(request);
  if (!auth.ok) return auth.response;
  const { supabase, club } = auth.context;

  // Pagination does not apply to an export: the file holds every match up to the cap.
  const params = new URLSearchParams(
    [...new URL(request.url).searchParams].filter(([key]) => key !== "page" && key !== "pageSize"),
  );
  const query = parseSignupListQuery(params);
  if (!query.ok) return signupsFailure("INVALID_REQUEST", 400);

  let result;
  try {
    result = await listSignupRowsForExport(supabase, club.id, query.filters);
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }

  const headers = new Headers({
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${signupsCsvFilename()}"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (result.truncated) headers.set("X-Export-Truncated", "true");
  return new Response(buildSignupsCsv(result.rows), { status: 200, headers });
}
