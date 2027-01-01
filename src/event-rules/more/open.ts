/** A rule's destination is fixed by its owner, never assembled from an event. */
export function checkOpen(value: unknown): string {
  if (typeof value !== 'string' || !value || value !== value.trim() || /[\u0000-\u0020\u007f]/.test(value)) throw new Error('open');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('open'); }
  switch (url.protocol) {
    case 'https:':
      if (!url.hostname || url.username || url.password || !/^https:\/\//i.test(value)) throw new Error('open');
      break;
    case 'shortcuts:':
      if (url.hostname !== 'run-shortcut' || url.pathname !== '' || !url.searchParams.get('name') || url.username || url.password || url.port) throw new Error('open');
      break;
    case 'maps:':
      if (!/^maps:\/\//i.test(value)) throw new Error('open');
      break;
    case 'elanous:':
      if (!/^elanous:\/\//i.test(value)) throw new Error('open');
      break;
    case 'geo:':
    case 'tel:':
      if (!value.slice(url.protocol.length) || value.slice(url.protocol.length).startsWith('//')) throw new Error('open');
      break;
    default: throw new Error('open');
  }
  return value;
}

/** Fixed destination opened when a notice is pressed. */
export const open = {
  name: 'open',
  check(value: unknown): boolean {
    if (value === undefined) return false;
    checkOpen(value);
    return true;
  },
};
