import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { SpotSeat } from './spot.js';

export function bootstrapPolicy() {
  const read = (name: string) => parse(readFileSync(new URL('../../../graphs/policies/' + name + '.yaml', import.meta.url), 'utf8'));
  const p = read('spot-bootstrap');
  const cap = (v: number, lo: number, hi: number) => {
    if (!Number.isFinite(v)) throw Error('Invalid bootstrap policy');
    return Math.max(lo, Math.min(hi, v));
  };
  if (!/^[a-z_][a-z0-9_-]*$/.test(p.worker_user)) throw Error('Invalid worker identity');
  const pins = { bun: p.bun_version, codex: read('hand-spawn').runtimes.codex.pin.version, eln: p.eln_version };
  if (!Object.values(pins).every(v => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v))) throw Error('Invalid runtime pins');
  return { publicKey: String(p.public_key), pins, install: { worker_user: String(p.worker_user), bun_archive: String(p.bun_archive), codex_package: String(p.codex_package), eln_package: String(p.eln_package) }, readyMs: cap(p.ready_minutes, 1, 60) * 60_000,
    leaseMs: cap(p.lease_seconds, 60, 3600) * 1000, nexusPort: cap(p.nexus_port, 1, 65535) };
}
export type BootstrapPolicy = ReturnType<typeof bootstrapPolicy>;
export type RuntimeLease = { scope: 'codex-mirror' | 'github-read'; token: string; expires: number };
// Provider adapters verify expected launch identity through spotSeat, never trust caller-supplied scope/host.
// Mirror tokens MUST be access-only (no refresh token), GitHub tokens repository-read-only.
export interface BootstrapRelay {
  bundle(): Promise<{ bytes: Uint8Array; signature: Uint8Array }>;
  leases(seat: SpotSeat, until: number): Promise<RuntimeLease[]>;
  nexus(seat: SpotSeat, port: number, event: 'heartbeat' | 'notice', data: object): Promise<void>;
  // Must persist dedupe by instanceId and retire even if reporting fails. No credential values in reports.
  retireOnce(seat: SpotSeat, step: string): Promise<void>;
}
export function validateLeases(value: RuntimeLease[], now: number, until: number) {
  if (!Array.isArray(value) || value.length !== 2 || new Set(value.map(v => v.scope)).size !== 2 ||
      value.some(v => !['codex-mirror', 'github-read'].includes(v.scope) || typeof v.token !== 'string' || !v.token ||
        !Number.isFinite(v.expires) || v.expires <= now || v.expires > until)) throw Error('Scoped leases refused');
  return value;
}
export async function bootstrapRoute(adapter: BootstrapRelay, policy: BootstrapPolicy, action: string,
  seat: SpotSeat | null, body: Record<string, unknown>, now: number) {
  const headers = { 'cache-control': 'no-store' };
  try {
    if (action === 'bootstrap' || action === 'bootstrap-signature') {
      const bundle = await adapter.bundle();
      return new Response(Uint8Array.from(action === 'bootstrap' ? bundle.bytes : bundle.signature), { headers });
    }
    if (!seat) return new Response(null, { status: 401, headers });
    if (action === 'credentials') {
      const until = Math.min(seat.expires, now + policy.leaseMs);
      return Response.json(validateLeases(await adapter.leases(seat, until), now, until), { headers });
    }
    if (action === 'notice' && typeof body.step === 'string' && /^(fetch|signature|install|leases|readiness|deadline)$/.test(body.step)) {
      await adapter.retireOnce(seat, body.step);
      return Response.json({ retired: true }, { headers });
    }
    return new Response(null, { status: 400, headers });
  } catch { return new Response(null, { status: 503, headers }); }
}

/** Cloud user-data: only public policy is embedded. Installer bytes run only after signature verification.
 * Signed installer contract: stdin JSON pins; install bun, pinned Codex, eln + repository dependencies;
 * expose bun/codex/eln on PATH. The base image needs bash, curl, openssl and python3, not tailnet. */
export function spotUserData(base: string, p = bootstrapPolicy()) {
  if (!/^https:\/\/[a-z0-9.-]+$/.test(base) || !/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+-----END PUBLIC KEY-----\s*$/.test(p.publicKey))
    throw Error('Bootstrap trust configuration missing');
  const config = Buffer.from(JSON.stringify({ base, ...p })).toString('base64');
  return `#!/bin/bash
set -eu
umask 077
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"
work=$(mktemp -d)
step=fetch
deadline=$(( $(date +%s) + ${Math.ceil(p.readyMs / 1000)} ))
remaining() { local left=$((deadline - $(date +%s))); [ "$left" -gt 0 ] || return 1; echo "$left"; }
failed() {
  rc=$?
  if [ "$rc" != 0 ]; then
    python3 - '${config}' "$step" <<'PY'
import base64,json,sys,urllib.request
p=json.loads(base64.b64decode(sys.argv[1]))
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
client=urllib.request.build_opener(NoRedirect)
def call(url, data=None, headers={}, method=None):
    req=urllib.request.Request(url, data=None if data is None else json.dumps(data).encode(), headers=headers, method=method)
    with client.open(req, timeout=10) as r: return r.read()
try:
    imds='http://169.254.169.254/latest/'
    token=call(imds+'api/token', headers={'X-aws-ec2-metadata-token-ttl-seconds':'60'}, method='PUT').decode()
    headers={'X-aws-ec2-metadata-token':token}
    identity={k:call(imds+'dynamic/instance-identity/'+k,headers=headers).decode() for k in ['document','pkcs7']}
    root=p['base']+'/v1/spot/'
    identity['nonce']=json.loads(call(root+'nonce',{}))['nonce']
    seat=json.loads(call(root+'hello',identity))
    call(root+'notice',{'step':sys.argv[2]}, {'Authorization':'Bearer '+seat['token'],'Content-Type':'application/json'})
except Exception: pass
PY
    systemctl poweroff >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
}
trap failed EXIT
cat > "$work/key" <<'KEY'
${p.publicKey.trim()}
KEY
budget=$(remaining)
curl -fsS --proto '=https' --max-time "$budget" '${base}/v1/spot/bootstrap' -o "$work/install"
curl -fsS --proto '=https' --max-time 30 '${base}/v1/spot/bootstrap-signature' -o "$work/signature"
step=signature
openssl dgst -sha256 -verify "$work/key" -signature "$work/signature" "$work/install" >/dev/null 2>&1
step=install
budget=$(remaining)
printf '%s' '${JSON.stringify({ pins: p.pins, install: p.install }).replaceAll("'", "'\"'\"'")}' | timeout "$budget" bash "$work/install" >/dev/null 2>&1
step=readiness
runuser -u '${p.install.worker_user}' -- env PATH="$PATH" eln grant spot-cell '${base}' '${base}/v1/spot/nonce' --turnkey --ready-deadline "$((deadline * 1000))"
systemctl poweroff >/dev/null 2>&1
`;
}
