"use client";

import { createContext, useContext } from "react";
import type { ClubAccess } from "@/lib/club-access";

// The club's accessFor() row (lib/club-access.ts), computed once on the server by the
// protected admin layout and handed to the client shell. null (no provider or
// no row) means not readable: no content mutation and no billing banners.
const ClubAccessValue = createContext<ClubAccess | null>(null);

export function ClubAccessProvider({
  access,
  children,
}: {
  access: ClubAccess | null;
  children: React.ReactNode;
}) {
  return <ClubAccessValue.Provider value={access}>{children}</ClubAccessValue.Provider>;
}

export function useClubAccess(): ClubAccess | null {
  return useContext(ClubAccessValue);
}
