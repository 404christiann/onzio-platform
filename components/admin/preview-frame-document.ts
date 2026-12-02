/**
 * A hidden iframe can expose its document before Chrome creates the srcDoc
 * roots. Its load event retries mounting once they are available.
 */
export function previewDocumentReady(doc: Document | null | undefined): doc is Document {
  return !!doc?.documentElement && !!doc.head && !!doc.body;
}
