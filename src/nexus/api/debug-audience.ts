// CONTEXT-OWNER-ISOLATION-AUDIT H-1 (2026-11-18) — who may open the operator-only debug envelope.
// Same credential rule as the operator SSE topics (`bearerCredential`, http-server `/v1/events`):
// only an owner bearer or an owner-issued temp token is an operator. Same-origin, noAuth and
// member cookies are not. A verified member owner always wins (member = never). Else 'unknown'.
import type { AcpAudience } from '../../acp/transport/types.js';
import { offeredAcpTokenFromUpgrade } from '../../boot/ws-bridge.js';
import { bearerCredential, promptVerifiedOwner } from './meta-auth.js';
import type { MetaApiOpts } from './meta-api-opts.js';
import { registerRequestDevice, requestDevice } from './request-device.js';

export async function requestDebugAudience(req: Request, opts: MetaApiOpts | undefined): Promise<AcpAudience> {
  if (!opts) return 'unknown';
  if (await promptVerifiedOwner(req, opts)) return 'member';
  // WS upgrades carry the token in `Sec-WebSocket-Protocol: bearer.<t>`; HTTP in Authorization.
  const offered = offeredAcpTokenFromUpgrade(req);
  const probe = offered ? new Request(req.url, { headers: { authorization: `Bearer ${offered}` } }) : req;
  // A phone's key is good on that phone alone: without the device the gate saw, the owner's own phone counted as nobody (12-29).
  const device = requestDevice(req);
  if (probe !== req && device) registerRequestDevice(probe, device);
  const credential = bearerCredential(probe, opts);
  return credential === 'bearer-match' || credential === 'temp-token' ? 'operator' : 'unknown';
}
