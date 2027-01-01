// A picture of the own computer is shown by its address, and there only the page on that computer needs no key. A phone or another computer
// has a key, and the computer takes it only beside the address, never in it: so where the plain address is refused, the picture is read with the key.

/** Reads an own address; the key that stands in it goes along as a key, and no longer in the address. */
export function readOwn(address: string): Promise<Response> {
  const at = address.indexOf('?'), asked = new URLSearchParams(at < 0 ? '' : address.slice(at + 1)), key = asked.get('auth');
  if (!key || address.startsWith('data:') || address.startsWith('blob:')) return fetch(address, { cache: 'no-store' });
  asked.delete('auth');
  const rest = asked.toString();
  return fetch(address.slice(0, at) + (rest ? `?${rest}` : ''), { cache: 'no-store', headers: { authorization: `Bearer ${key}` } });
}
