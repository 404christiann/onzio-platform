import { unstable_noStore as noStore } from "next/cache";
import { notFound } from "next/navigation";

// Public club pages are ISR with dynamicParams on, so an unknown path would otherwise write one cached
// 404 per random slug/UUID. noStore() before notFound() opts this request out of the Full Route Cache.
export function uncachedNotFound(): never {
  noStore();
  notFound();
}
