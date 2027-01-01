// Pages that members publish are served by our own relay and member server; this copy has neither.
export interface PublishedSitesOptions {
  readonly memberUrl: string;
  readonly token: string;
  readonly fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  readonly timeoutMs: number;
}

export function createPublishedSites(_options: PublishedSitesOptions): (req: Request, site: { user: string; app: string }, visitor: string) => Promise<Response> {
  console.error('Serving published member pages is not in the public copy: their addresses answer 404.');
  return async () => new Response(null, { status: 404 });
}

/** The address the edge proxy saw. It adds its own line last; anything before that was written by the visitor. */
export const visitorAddress = (req: Request, socket: string | undefined): string =>
  (socket && !/^(?:127\.|::1$|::ffff:127\.)/.test(socket) ? socket : req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim()) ?? '';
