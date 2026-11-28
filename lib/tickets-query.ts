import { TICKET_ARTWORK_SLOTS, hydrateTicketsContent, type TicketsContent, type TicketsPageContent, type TicketsSnapshot } from "@/lib/tickets-content";
import type { supabase } from "@/lib/supabase";
import { renderableLink } from "@/lib/link-destination";
export async function fetchTicketsContent(clubId: string, client: typeof supabase): Promise<TicketsPageContent> {
    const { data, error } = await client.from("cinematic_tickets_content").select("*").eq("club_id", clubId).maybeSingle();
    if (error)
        throw new Error("Unable to load Tickets content.");
    if (!data)
        return hydrateTicketsContent(null, []);
    // A purchase link saved under an older rule goes blank (Buy Tickets inactive) instead of failing the page.
    const stored = data.content as unknown as TicketsContent;
    const content = { ...stored, purchaseUrl: renderableLink(stored.purchaseUrl), artwork: Object.fromEntries(TICKET_ARTWORK_SLOTS.map(slot => [slot, { assetId: data[`${slot}_media_asset_id`], alt: (data.content as unknown as TicketsContent).artwork[slot].alt }])) } as TicketsContent;
    const ids = TICKET_ARTWORK_SLOTS.map(slot => content.artwork[slot].assetId).filter((id): id is string => !!id);
    const assets = ids.length ? await client.from("media_assets").select("id,storage_bucket,storage_path,width,height").eq("club_id", clubId).eq("status", "published").is("deleted_at", null).in("id", ids) : { data: [], error: null };
    if (assets.error)
        throw new Error("Unable to load Tickets artwork.");
    return hydrateTicketsContent(content, assets.data as TicketsSnapshot["media"]);
}
