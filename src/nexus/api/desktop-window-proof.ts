// WEAVE-OWNER-WINDOW — did this request come from the Elanous window on this PC? All of these are needed: a connection of this PC
// without a proxy, the window's own page (a website on another address is refused), the secret of an app running now, and the owner
// token the app's main process adds. The page never holds either secret, and neither is written to an address or a log.
import { isSameOriginRequest } from '../../boot/check-same-origin.js';
import { verifyDesktopSecretHeader } from '../../boot/desktop-secret.js';
import { bearerCredential, getAuthPeerAddress } from './meta-auth.js';
import type { MetaApiOpts } from './meta-api-opts.js';

export function isOwnDesktopWindow(req: Request, metaApi: MetaApiOpts, home?: string): boolean {
  const origin = req.headers.get('origin');
  return isSameOriginRequest(req, getAuthPeerAddress(req))
    && (origin === null || origin === new URL(req.url).origin)
    && bearerCredential(req, metaApi) === 'bearer-match'
    && (home ? verifyDesktopSecretHeader(req, home) : verifyDesktopSecretHeader(req));
}
