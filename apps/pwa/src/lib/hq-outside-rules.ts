// The two lines of the outside door, read without React: daemon-config asks here before each request.
export const HQ_OUTSIDE_META = 'elanous-hq-outside', HQ_OUTSIDE_PATHS_META = 'elanous-hq-outside-paths';
export type DocumentHead = Pick<Document, 'querySelector'>;

export function metaContent(name: string, doc: DocumentHead | undefined = typeof document === 'undefined' ? undefined : document): string | null {
  try { return doc?.querySelector?.(`meta[name="${name}"]`)?.getAttribute('content') ?? null; } catch { return null; }
}
export const hqOutsideNow = (doc?: DocumentHead): boolean => metaContent(HQ_OUTSIDE_META, doc) !== null;

/** Does this request pass the door? Null: this page stands behind no door. `*` is one piece of a path. */
export function outsideForwards(path: string, doc?: DocumentHead): boolean | null {
  if (!hqOutsideNow(doc)) return null;
  const asked = path.split(/[?#]/)[0]!.split('/');
  return (metaContent(HQ_OUTSIDE_PATHS_META, doc) ?? '').split(',').some((one) => {
    const pieces = one.trim().split('/');
    return pieces.length > 1 && pieces.length === asked.length && pieces.every((piece, at) => (piece === '*' ? asked[at] !== '' : piece === asked[at]));
  });
}

/** The name of this headquarters is the first piece of its address (hq.elanous.app → hq): its terminals are opened by it. */
export function terminalAddress(page: string, hostname: string): string {
  return `${page}/#h=${encodeURIComponent(hostname.split('.')[0]!)}`;
}

/** Whether a link may be followed here: a page whose part is open, a place on the same page, a file handed over by the page itself, or another site. */
export function opensOutside(href: string, open: readonly string[]): boolean {
  if (!href.startsWith('/') || href.startsWith('//')) return true;
  const path = href.replace(/[?#].*$/u, '').replace(/^\/app(?=\/)/u, '').replace(/\/+$/u, '') || '/';
  return path.startsWith('/v1/') || open.some((one) => { const page = one.replace(/^\/app(?=\/)/u, '').replace(/\/+$/u, ''); return path === page || path.startsWith(`${page}/`); });
}
