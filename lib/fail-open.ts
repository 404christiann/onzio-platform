// Runs a public-page side read, logging and returning `fallback` if it fails. The fallback is applied at the call
// site, OUTSIDE any Data Cache entry, so the strict loader still never stores a failed read. Never use this for the
// club-context lookup: those errors must rethrow so Next keeps the last good page.
export async function failOpen<T>(label: string, read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    console.error(`club layout: ${label} read failed`, error);
    return fallback;
  }
}
