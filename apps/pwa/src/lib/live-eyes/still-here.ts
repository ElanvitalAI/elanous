// A hidden or frozen page cannot assure the daemon that someone is still present.
// The daemon owns the deadline; this is only the page's sign of life.
export function pageCanSayStillHere(doc: Pick<Document, 'visibilityState'> | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  return !doc || doc.visibilityState === 'visible';
}
