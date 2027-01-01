export function deviceKind(nav: { userAgent: string; maxTouchPoints?: number }): 'computer' | 'phone' {
  return /iPhone|iPad|iPod|Android|Mobile/i.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && (nav.maxTouchPoints ?? 0) > 1) ? 'phone' : 'computer';
}
