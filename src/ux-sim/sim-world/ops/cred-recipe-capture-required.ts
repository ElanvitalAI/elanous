import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export async function exercise(ctx: SimWorldScenarioContext, kind: 'missing' | 'agent' | 'idle' | 'handed-off') {
  const old = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  const root = mkdtempSync(join(ctx.universeRoot, 'capture-required-'));
  const actions: string[] = [];
  let polls = 0;
  try {
    setElanousConfigDir(root);
    const dir = join(root, 'recipes', 'credentials');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'renew.yaml'), `schema: recipe@1\nkind: credential\nsteps:\n  - { verb: open, url: https://issuer.invalid/issue }\n${kind === 'missing' ? '' : "  - { verb: capture, secretRef: 'site:issuer.invalid:API_KEY', selector: '#key' }\n"}`);
    setDesktopBrowserDeps({
      home: () => root, readDir: () => ['browser-bridge.json'],
      readText: () => JSON.stringify({ port: 4321, token: 'synthetic' }),
      fetchImpl: async (path, init) => {
        const op = new URL(path).pathname.split('/').pop()!;
        const args = JSON.parse(String(init.body));
        actions.push(op);
        if (op === 'state' && args.credentialRecipe) return Response.json({ ok: true, captureSupported: true, handoff: { mode: 'idle' } });
        if (op === 'open') return Response.json({ ok: true, url: 'https://issuer.invalid/issue', loading: false, ...(kind === 'missing' ? {} : { handoff: { mode: kind } }) });
        if (op === 'state') return Response.json({ ok: true, handoff: { mode: ++polls === 1 ? 'handed-off' : 'returned' } });
        if (op === 'takeover') return Response.json({ ok: true, url: 'https://issuer.invalid/issue', handoff: { mode: 'agent' } });
        if (op === 'capture') return Response.json({ ok: true, operation: 'capture', secretRef: 'site:issuer.invalid:API_KEY', site: 'https://issuer.invalid' });
        return Response.json({ ok: false });
      },
    });
    const runtime = DESKTOP_BROWSER_RUNTIMES.find(item => item.id === 'desktop_browser_credential_recipe')!;
    const response = await runtime.run({ name: 'renew' }, { surface: 'mcp' }) as Record<string, unknown>;
    const { output, ...result } = response;
    assert.deepEqual(JSON.parse(String(output)), result);
    if (kind === 'missing') {
      assert.deepEqual(result, { ok: false, code: 'invalid-recipe', step: 0, captured: [] });
      assert.deepEqual(actions, []);
    } else {
      assert.deepEqual(result, { ok: true, captured: ['site:issuer.invalid:API_KEY'] });
      assert.deepEqual(actions, kind === 'handed-off' ? ['state', 'open', 'state', 'state', 'takeover', 'capture'] : ['state', 'open', 'capture']);
    }
    ctx.recorder.event('credential-recipe.case', { kind, actions });
  } finally {
    setDesktopBrowserDeps(null);
    old ? setElanousConfigDir(old, source) : resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CRED-RECIPE-CAPTURE-REQUIRED', title: 'Credential renewal requires capture and resumes after handoff',
  async run(ctx) {
    try {
      for (const kind of ['missing', 'agent', 'idle', 'handed-off'] as const) await exercise(ctx, kind);
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
