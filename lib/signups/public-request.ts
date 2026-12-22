import { isPublicSiteOpen } from "@/lib/club-access";
import { getClubContext } from "@/lib/club-context";
import { ContractError } from "@/lib/contract-error";
import { SignupPublicError } from "@/lib/signups/public-contracts";
import { verifiedClubRequestOrigin } from "@/lib/stripe-config";

/** The open public club for a request, from the trusted host only, and its verified public origin. */
export async function resolvePublicSignupClub(request: Request) {
  const requestHost = request.headers.get("host");
  try {
    const club = await getClubContext({ hostname: requestHost ?? "" });
    if (club.lifecycle !== "active" || !isPublicSiteOpen(club.publicAccess)) {
      throw new SignupPublicError("SIGNUP_SITE_NOT_FOUND");
    }
    return {
      id: club.id,
      name: club.name,
      /** Verified lazily, so a malformed request is refused before the origin is checked. */
      publicBaseUrl: () => verifiedClubRequestOrigin({ primaryDomain: club.primaryDomain, clubSlug: club.slug, requestHost }),
    };
  } catch (error) {
    if (error instanceof ContractError) throw new SignupPublicError("SIGNUP_SITE_NOT_FOUND");
    throw error;
  }
}
