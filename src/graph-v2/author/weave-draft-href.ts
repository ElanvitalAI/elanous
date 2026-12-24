/** The page that opens a kept draft on the canvas: one address for the chat card, the result card and the desktop menu. */
export const weaveDraftHref = (draftId: string): string => `/app/editor/?mode=workflow&weaveDraft=${encodeURIComponent(draftId)}`;
