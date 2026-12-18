// NETWORK-PREFLIGHT-CHECK ⇄ DOCTOR-REMEDY-CHAOS — the preflight port the chaos battery (DRC-REMEDY-PREFLIGHT) holds to its
// contract: endpoints + a probe → 'ok' or ONE symptom code (the same codes `elanous doctor network` reports), the blocked
// endpoints, and one human line naming them and the next step. One call = one probe per endpoint (no retries).
import { preflightSymptom, type FailureKind } from './network-preflight.js';

export type PreflightProbeResult = 'ok' | FailureKind;
export interface PreflightPortInput { readonly endpoints: readonly string[]; readonly probe: (endpoint: string) => Promise<PreflightProbeResult> }
export interface PreflightPortResult { readonly code: string; readonly line: string; readonly blocked: readonly string[] }

const NEXT: Record<string, string> = {
  NET_TLS_INTERCEPTED: 'a company proxy is opening HTTPS — ask IT to exempt these hosts from inspection, or import an offline repair kit',
  NET_DNS_UNRESOLVED: 'these names do not resolve — check the network/DNS, or import an offline repair kit',
  NET_REFUSED: 'connections are refused — ask IT to allow HTTPS (443) to these hosts (elanous doctor network prints the request)',
  NET_TIMEOUT: 'no answer — the network is slow or silently blocked; try again on another network or import an offline repair kit',
};

export async function preflightPort(input: PreflightPortInput): Promise<PreflightPortResult> {
  const results = await Promise.all(input.endpoints.map(async (e) => {
    try { return [e, await input.probe(e)] as const; } catch { return [e, 'refused'] as const; }
  }));
  const blocked = results.filter(([, r]) => r !== 'ok').map(([e]) => e);
  const code = preflightSymptom(results.flatMap(([, r]) => (r === 'ok' ? [] : [r])));
  if (code === 'ok') return { code, blocked: [], line: `Network preflight: all ${input.endpoints.length} endpoints reachable` };
  return { code, blocked, line: `Network preflight ${code}: ${blocked.join(', ')} blocked — ${NEXT[code]}` };
}
