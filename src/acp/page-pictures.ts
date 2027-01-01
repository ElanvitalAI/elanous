// PAGE-PICTURE-IS-WHOLE — a page of an answer names its photos by their address in this chat's store (src/works/chat-picture.ts); the chat puts
// the bytes in when it draws, saves or opens the page. The words of the conversation keep the short address only.

const PICTURE = /file:\/\/\/[^\s"'<>()\\?#]*\/att-[0-9a-z]+-[0-9a-z]{4}\/[^\s"'<>()\\/?#]+\.(?:png|jpe?g|gif|webp)(?=["')\s>])/giu;
/** Photo data a model wrote by hand. A tiny one (a dot, a spacer) is left alone; a longer one is never right. */
const BY_HAND = /data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]{400,}(?=["')])/giu;
/** Stands where a picture is still coming or could not be put in. */
export const NO_PICTURE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 4 3'%3E%3Crect width='4' height='3' fill='%23e8e8ec'/%3E%3C/svg%3E".replaceAll("'", '%27');

/** `read` gives a picture as a data: address, or null when there is none. `missing`: how many could not be put in. */
export async function withPagePictures(html: string, read: (address: string) => Promise<string | null>): Promise<{ html: string; missing: number }> {
  const found = new Map<string, string | null>();
  await Promise.all([...new Set(html.match(PICTURE) ?? [])].map(async (address) => { found.set(address, await read(address)); }));
  let missing = 0;
  const instead = (): string => { missing += 1; return NO_PICTURE; };
  return { html: html.replace(BY_HAND, instead).replace(PICTURE, (address) => found.get(address) ?? instead()), missing };
}
