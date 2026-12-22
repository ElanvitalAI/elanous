import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';

const template = readFileSync(new URL('../../../../graphs/policies/credential-recipes/tailscale.yaml', import.meta.url), 'utf8');
const recipe = parse(template);
const open = recipe.steps.find((s: { verb: string }) => s.verb === 'open');
const capture = recipe.steps.find((s: { verb: string }) => s.verb === 'capture');
const origin = new URL(open.url).origin;

for (const fault of ['none', 'cancelled', 'denied', 'wrong-origin', 'missing-recipe', 'without-handoff']) {
  test('Tailscale user recipe through desktop runtime · ' + fault, async () => {
    const old = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const backend = currentBackendId();
    const root = mkdtempSync(join(tmpdir(), 'tailscale-recipe-'));
    const issued = randomUUID();
    const actions: string[] = [];
    let returned = false, resumed = false;
    try {
      setElanousConfigDir(root);
      useBackend('file');
      const dir = join(root, 'recipes', 'credentials');
      mkdirSync(dir, { recursive: true });
      if (fault !== 'missing-recipe') writeFileSync(join(dir, 'tailscale.yaml'), fault === 'without-handoff'
        ? stringify({ ...recipe, steps: recipe.steps.filter((s: { verb: string }) => s.verb !== 'handoff') }) : template);
      // Fake site events enter the real authenticated bridge client. The desktop alone owns the value.
      setDesktopBrowserDeps({
        home: () => root, readDir: () => ['browser-bridge.json'],
        readText: () => JSON.stringify({ port: 4321, token: 'synthetic' }),
        fetchImpl: async (path, init) => {
          const op = new URL(path).pathname.split('/').pop()!;
          const args = JSON.parse(String(init.body));
          actions.push(op);
          const ok = (data: object) => Response.json({ ok: true, title: issued, ...data });
          if (op === 'state' && args.credentialRecipe) return ok({ captureSupported: true, handoff: { mode: 'idle' } });
          if (op === 'open' && args.url === open.url) return ok({ url: origin });
          if (op === 'handoff') {
            returned = fault !== 'cancelled';
            return ok({ handoff: { mode: 'handed-off' } });
          }
          if (op === 'state') return ok({ handoff: { mode: returned ? 'returned' : 'idle' } });
          if (op === 'takeover' && returned) {
            resumed = true;
            return ok({ url: fault === 'wrong-origin' ? origin + ':8443' : origin, handoff: { mode: 'agent' } });
          }
          if (op === 'capture' && resumed && fault !== 'denied' && args.secretRef === capture.secretRef && args.selector === capture.selector) {
            await setSecretAsync(args.secretRef, issued);
            return ok({ operation: op, secretRef: capture.secretRef, site: origin });
          }
          return Response.json({ ok: false, error: issued });
        },
      });
      const runtime = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_credential_recipe')!;
      const result = await runtime.run({ name: 'tailscale' }, { surface: 'mcp' });
      expect(JSON.stringify(result)).not.toContain(issued);
      expect(await getSecretAsync(capture.secretRef)).toBe(fault === 'none' ? issued : undefined);
      if (fault === 'none') {
        expect(result).toMatchObject({ ok: true, captured: [capture.secretRef] });
        expect(actions).toEqual(['state', 'open', 'handoff', 'state', 'takeover', 'capture']);
      } else {
        expect(result).toMatchObject({ ok: false, captured: [] });
        if (fault === 'missing-recipe') expect(actions).toEqual([]);
        if (fault === 'cancelled' || fault === 'wrong-origin') expect(actions).not.toContain('capture');
      }
    } finally {
      setDesktopBrowserDeps(null);
      old ? setElanousConfigDir(old, source) : resetElanousConfigDir();
      useBackend(backend);
      rmSync(root, { recursive: true, force: true });
    }
  });
}
