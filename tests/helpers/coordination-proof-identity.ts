import { z } from "zod";

// Each coordination proof owns one synthetic tenant. By default its slug and hostname come from its
// random club ID, so a club left behind by a crashed run never collides with a later run. The two
// browser proofs must serve the fixed host pilot.localhost, so they opt into the legacy "pilot"
// identity. Recovery accepts exactly these two identities for a journal's club ID, which keeps
// journals written before the unique identity existed recoverable.
export type CoordinationProofIdentityKind = "unique" | "pilot";
export type CoordinationProofTenant = { slug: string; hostname: string };

export function coordinationProofTenant(clubId: string, identity: CoordinationProofIdentityKind = "unique"): CoordinationProofTenant {
  const id = z.uuid().parse(clubId).toLowerCase();
  // 19 characters of prefix plus 32 hex digits keeps the slug valid for onzio.clubs and inside one
  // 63-character DNS label.
  const slug = identity === "pilot" ? "pilot" : `coordination-proof-${id.replaceAll("-", "")}`;
  return { slug, hostname: `${slug}.localhost` };
}

// The tenant a proof club with this slug is allowed to have, or undefined when the slug is neither
// the club's derived identity nor the legacy pilot identity.
export function ownedCoordinationProofTenant(clubId: string, slug: unknown): CoordinationProofTenant | undefined {
  return (["unique", "pilot"] as const).map(kind => coordinationProofTenant(clubId, kind)).find(tenant => tenant.slug === slug);
}
