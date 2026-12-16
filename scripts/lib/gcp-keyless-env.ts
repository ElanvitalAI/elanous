#!/usr/bin/env bun
// gcp-keyless-env.ts --role reader|actor — the shell seam of src/fleet/gcp-keyless-auth.ts (GCP-KEYLESS-AUTOMATION-AUTH).
// Prints shell exports for `eval` (the same contract as `eln secret env`): refused on a terminal so values never land on a screen.
//   wif          → CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE · GOOGLE_APPLICATION_CREDENTIALS · the WIF subject's AWS env · GCP_AUTH_MODE=wif
//                  and `unset CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT` (the config already IS the SA — no human session)
//   legacy       → GCP_AUTH_MODE=legacy only (no WIF config on this host · callers keep their impersonation flags)
//   unmeasurable → GCP_AUTH_MODE=unmeasurable · GCP_AUTH_REASON (exit 0 · callers report «측정 불가», never «0 VMs»)
// --stop-guard  → stdin = `gcloud compute instances describe --format=json` · exit 0 = allowed · 3 = refused (keep-on · unreadable)
//                  — the actor's one stop/delete guard (gcpStopGuard), not a second copy in shell
//   always       → GCP_KEEP_ON_LABELS (comma list · policy keep_on_labels · the actor refuses stop/delete of a VM carrying one)
import { gcpAutomationAuth, gcpStopGuard, HUMAN_SESSION_ENV, loadGcpAuthPolicy, type GcpAutomationRole } from '../../src/fleet/gcp-keyless-auth.js';

const q = (v: string) => `'${v.replaceAll("'", `'\\''`)}'`;
export function keylessExports(role: GcpAutomationRole, auth = gcpAutomationAuth(role)): string {
  const pol = loadGcpAuthPolicy();
  const keepOn = `export GCP_KEEP_ON_LABELS=${q(pol.keepOnLabels.join(','))}\n`;   // the actor's stop/delete guard keys (policy, not shell literals)
  if (auth.mode === 'legacy') return `export GCP_AUTH_MODE=legacy\n${keepOn}`;
  if (auth.mode === 'unmeasurable') return `export GCP_AUTH_MODE=unmeasurable GCP_AUTH_REASON=${q(auth.reason)}\n${keepOn}`;
  const names = ['CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE', 'GOOGLE_APPLICATION_CREDENTIALS', ...pol.awsEnv, 'AWS_REGION'];
  const lines = names.filter(n => auth.env[n]).map(n => `export ${n}=${q(String(auth.env[n]))}`);
  return [...lines, `unset ${[...HUMAN_SESSION_ENV, 'AWS_PROFILE', 'AWS_SESSION_TOKEN'].join(' ')}`,
    `export GCP_AUTH_MODE=wif GCP_AUTH_SA=${q(auth.serviceAccount)}`, ''].join('\n') + keepOn;
}

/** stdin JSON → the guard verdict · unreadable input = refused (fail closed). */
export function stopGuardVerdict(stdin: string): { rc: 0 | 3; why: string } {
  let labels: Record<string, string> | null;
  try { const v = JSON.parse(stdin) as { labels?: unknown }; labels = v && typeof v === 'object' ? ((v.labels ?? {}) as Record<string, string>) : null; } catch { labels = null; }
  if (!labels || typeof labels !== 'object') return { rc: 3, why: 'refused: instance labels unreadable' };
  const g = gcpStopGuard(labels);
  return g.allowed ? { rc: 0, why: 'allowed' } : { rc: 3, why: g.reason };
}

if (import.meta.main) {
  if (process.argv.includes('--stop-guard')) {
    const v = stopGuardVerdict(await new Response(Bun.stdin.stream()).text());
    process.stderr.write(`${v.why}\n`); process.exit(v.rc);
  }
  const i = process.argv.indexOf('--role'); const role = process.argv[i + 1];
  if (i < 0 || (role !== 'reader' && role !== 'actor')) { process.stderr.write('usage: gcp-keyless-env.ts --role reader|actor | --stop-guard\n'); process.exit(2); }
  if (process.stdout.isTTY) { process.stderr.write('refused: prints credentials — pipe it into eval, never a terminal\n'); process.exit(2); }
  process.stdout.write(keylessExports(role));
}
