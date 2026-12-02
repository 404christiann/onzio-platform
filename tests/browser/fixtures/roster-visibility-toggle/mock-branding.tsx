// Stands in for @/components/ClubBrandingProvider in the Vite fixture so the card renders without Supabase.
const logo = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'/%3E";

export function useClubBranding() {
  return { clubLogoUrl: logo };
}
