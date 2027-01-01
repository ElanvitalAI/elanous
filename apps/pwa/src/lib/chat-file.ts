// CHAT-FILE-OPENS — an answer names a file by its place on the computer («…/attachments/att-…/small.png»). A browser takes that
// for an address of the app and shows {"error":"not-found"}. Here the place is recognised; the bytes come through /v1/chat-files.

import { PICTURE_PART_BYTES } from '../../../../src/works/made-picture';

/** The folders of a computer that no page of the app is under. */
const PLACE = /^(?:\/(?:private\/)?(?:tmp|var)\/|\/Users\/|\/home\/|\/root\/|~\/|[A-Za-z]:[\\/])/;

/** The place on the computer an answer's link names, or null for a real address. */
export function chatFilePlace(href: string | undefined): string | null {
  if (!href) return null;
  let place = href.trim();
  try { place = /^file:\/\//i.test(place) ? decodeURIComponent(new URL(place).pathname).replace(/^\/([A-Za-z]:)/, '$1') : decodeURIComponent(place); } catch { /* a real % in the name: taken as written */ }
  return PLACE.test(place) ? place : null;
}

export const chatFileAddress = (session: string, place: string, made?: 'screen' | number): string => `/v1/chat-files/raw?${new URLSearchParams({ session, path: place, ...(made === undefined ? {} : { made: String(made) }) })}`;
export const chatFileName = (place: string): string => place.split(/[\\/]/).pop() || 'file';

/** PAGE-PICTURE-IS-WHOLE — a picture of this chat as a data: address the closed page can show. null: there is no such picture. */
export async function chatPicture(client: { fetchResponse(path: string): Promise<Response> }, session: string, address: string, made?: 'screen'): Promise<string | null> {
  const place = chatFilePlace(address);
  if (!place) return null;
  try {
    const answer = await client.fetchResponse(chatFileAddress(session, place, made)), type = answer.headers.get('content-type') ?? '';
    if (!answer.ok || !/^image\/(?:png|jpeg|gif|webp)$/.test(type)) return null;
    const bytes = new Uint8Array(await answer.arrayBuffer());
    let raw = '';
    for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${type};base64,${btoa(raw)}`;
  } catch { return null; }
}

/** CHAT-EDITS-A-PICTURE — the whole made picture, in parts small enough for the relay. null: it could not be had whole. */
export async function wholeMadePicture(client: { fetchResponse(path: string): Promise<Response> }, session: string, place: string): Promise<Blob | null> {
  const parts: ArrayBuffer[] = [];
  try {
    for (let n = 0; n < 100; n++) { // not-policy: 50 MB; the store takes 10
      const answer = await client.fetchResponse(chatFileAddress(session, place, n));
      if (!answer.ok) return null;
      const part = await answer.arrayBuffer();
      parts.push(part);
      if (part.byteLength !== PICTURE_PART_BYTES) return new Blob(parts, { type: answer.headers.get('content-type') ?? '' });
    }
  } catch { /* the line broke */ }
  return null;
}

/** The phone's own sheet (save to photos, send on) where there is one for files; else a download. */
export async function saveChatFile(name: string, blob: Blob): Promise<void> {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (error) { if ((error as { name?: string }).name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000); // wait-reason: the browser reads the address after the click
}
