// Map handoff URLs only: no network, location access, or logging.
export interface MapDestination { name: string; address: string; lat: number | null; lng: number | null }
export type MapProvider = 'kakao' | 'naver' | 'apple';
const point = (p: MapDestination) => p.lat !== null && p.lng !== null;
const query = (p: MapDestination) => p.address || p.name;

export function kakaoMap(p: MapDestination): string {
  return point(p)
    ? `https://map.kakao.com/link/map/${encodeURIComponent(p.name)},${p.lat},${p.lng}`
    : `https://map.kakao.com/?q=${encodeURIComponent(query(p))}`;
}
export function appleMap(p: MapDestination): string {
  const params = new URLSearchParams({ q: point(p) ? p.name : query(p) });
  if (point(p)) params.set('ll', `${p.lat},${p.lng}`);
  return `https://maps.apple.com/?${params}`;
}
export function naverMap(p: MapDestination, phone: boolean): string {
  // The desktop search page is not a published interface and may stop answering.
  const q = encodeURIComponent(query(p));
  if (!phone || !point(p)) return `https://map.naver.com/p/search/${q}`;
  const fallback = encodeURIComponent(`https://map.naver.com/p/search/${q}`);
  // Chrome on Android hands the intent to Naver, or opens this web search if it is absent.
  return `intent://place?lat=${p.lat}&lng=${p.lng}&name=${encodeURIComponent(p.name)}&appname=com.elanous#Intent;scheme=nmap;package=com.nhn.android.nmap;S.browser_fallback_url=${fallback};end`;
}
export function mapLink(provider: MapProvider, p: MapDestination, phone = false): string {
  if (provider === 'kakao') return kakaoMap(p);
  if (provider === 'apple') return appleMap(p);
  return naverMap(p, phone);
}
