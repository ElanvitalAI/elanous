import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { liveSiteVault } from '../../../browser-companion/site-vault.js';
import { parseCompanionPolicy } from '../../../browser-companion/protocol.js';
import { fillSavedSignIn, FIELD_HOST_FUNCTION, FILL_FIELD_FUNCTION } from '../../../browser-shared/site-credentials.js';
import type { Cdp } from '../../../browser-shared/browser-agent-actions.js';
import type { SimWorldScenario } from '../types.js';

export const cases = ['fill', 'missing-token', 'cli-error', 'deny', 'timeout', 'oversized'] as const;
export async function runOpScene(kind: typeof cases[number]) {
  const dir = mkdtempSync(join(tmpdir(), 'op-vault-scene-'));
  const secret = ' synthetic-password-with-spaces ';
  const token = 'synthetic-service-token';
  const host = 'signin.example.test'; // Synthetic world fact, never a production host.
  const ref = 'op://synthetic-vault/login/password';
  try {
    // Real execFile boundary, no installed op or remote account. Failure stdout/stderr are deliberately sensitive.
    writeFileSync(join(dir, 'op'), `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(join(dir, 'called'))}, '1');
if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(['read', '--no-newline', ${JSON.stringify(ref)}]) ||
    process.env.OP_SERVICE_ACCOUNT_TOKEN !== ${JSON.stringify(token)} || process.env.OP_CONNECT_TOKEN || process.env.OP_SESSION_test) process.exit(9);
const secret = ${JSON.stringify(secret)};
if (${JSON.stringify(kind)} === 'cli-error') { process.stdout.write(secret); process.stderr.write(secret); process.exit(1); }
else if (${JSON.stringify(kind)} === 'timeout') { setTimeout(() => process.stdout.write(secret), 10000); }
else if (${JSON.stringify(kind)} === 'oversized') { process.stdout.write(secret.repeat(1000)); }
else process.stdout.write(secret);
`, { mode: 0o700 });
    const vault = liveSiteVault(parseCompanionPolicy().credentials, {
      provider: 'op', op: { timeout_ms: kind === 'timeout' ? 200 : 3000, max_bytes: 1024, sites: { [host]: { password: ref } } },
    }, { PATH: `${dir}:${process.env.PATH}`, HOME: dir,
      OP_SERVICE_ACCOUNT_TOKEN: kind === 'missing-token' ? undefined : token,
      OP_CONNECT_TOKEN: 'must-not-inherit', OP_SESSION_test: 'must-not-inherit' } as Partial<NodeJS.ProcessEnv> as NodeJS.ProcessEnv);
    const present = await vault.has(host);
    const unknown = await vault.has('unmapped.example.test');
    const beforeConsent = existsSync(join(dir, 'called'));
    let fills = 0;
    let exactValue = false;
    const cdp: Cdp = async (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Runtime.evaluate') return { result: { objectId: 'password' } };
      if (method === 'Runtime.callFunctionOn') {
        if (params?.functionDeclaration === FIELD_HOST_FUNCTION) return { result: { value: host } };
        if (params?.functionDeclaration === FILL_FIELD_FUNCTION) {
          fills++;
          exactValue = (params.arguments as { value: unknown }[])[0]?.value === secret;
          return { result: { value: true } };
        }
        return { result: { subtype: 'null' } };
      }
      return {};
    };
    let result: unknown;
    let error = '';
    try { result = await fillSavedSignIn(cdp, { host, vault, present, ask: async () => kind !== 'deny' }); }
    catch (e) { error = e instanceof Error ? e.message : String(e); }
    const serialized = JSON.stringify({ result, error, present, unknown });
    return { fills, exactValue, beforeConsent, present: present.password, unknown: unknown.password,
      called: existsSync(join(dir, 'called')), failed: !!error,
      leaked: [secret, token].filter(value => serialized.includes(value)).length };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: SimWorldScenario[] = cases.map(kind => ({
  id: kind === 'fill' ? 'GOAL-BROWSER-EXTERNAL-VAULT-1PASSWORD-PROOF' : `BROWSER-EXTERNAL-VAULT-1PASSWORD-${kind.toUpperCase()}`,
  title: `1Password service-account browser fill: ${kind}`,
  async run(ctx) {
    const observed = await runOpScene(kind);
    ctx.recorder.event('browser.op.fill', observed);
    const success = kind === 'fill';
    const ok = observed.fills === (success ? 1 : 0) && observed.exactValue === success
      && !observed.beforeConsent && observed.present && !observed.unknown
      && observed.called === !['missing-token', 'deny'].includes(kind)
      && observed.failed === !success && observed.leaked === 0;
    return ok ? { ok: true } : { ok: false, reason: 'op-fill-contract', diff: JSON.stringify(observed) };
  },
}));
