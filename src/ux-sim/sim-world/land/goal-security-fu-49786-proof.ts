// Synthetic replay of the credential template from PR #49786. The security-check
// finding itself is not present in the repository, so this is partial evidence.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { proveCredentialRecipes } from '../supervisors/GOAL-CRED-RECIPES-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-49786-PROOF',
  title: 'Synthetic Tailscale credential recipe replay',
  async run(ctx) {
    const old = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
    const root = join(ctx.universeRoot, 'tailscale-security');
    const ref = 'site:console.tailscale.com:TAILSCALE_AUTH_KEY';
    const issued = 'synthetic-only-key-49786';
    try {
      setElanousConfigDir(root);
      useBackend('file');
      const dir = join(root, 'recipes', 'credentials');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'tailscale.yaml'), readFileSync(join(import.meta.dir, '../../../../graphs/policies/credential-recipes/tailscale.yaml')));
      const runtime = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_credential_recipe');
      assert.ok(runtime);
      for (const fault of ['wrong-origin', 'denied', 'success'] as const) {
        const actions: string[] = [];
        setDesktopBrowserDeps({
          home: () => root, readDir: () => ['browser-bridge.json'],
          readText: () => JSON.stringify({ port: 4321, token: 'synthetic' }),
          fetchImpl: async (path, init) => {
            const op = new URL(path).pathname.split('/').pop()!;
            const args = JSON.parse(String(init.body));
            actions.push(op);
            const ok = (facts: object) => Response.json({ ok: true, title: issued, ...facts });
            if (op === 'state' && args.credentialRecipe) return ok({ captureSupported: true, handoff: { mode: 'idle' } });
            if (op === 'open' && args.url === 'https://console.tailscale.com/admin/settings/keys') return ok({ url: 'https://console.tailscale.com' });
            if (op === 'handoff') return ok({ handoff: { mode: 'handed-off' } });
            if (op === 'state') return ok({ handoff: { mode: 'returned' } });
            if (op === 'takeover') return ok({ url: fault === 'wrong-origin' ? 'https://console.tailscale.com:8443' : 'https://console.tailscale.com', handoff: { mode: 'agent' } });
            if (op === 'capture' && fault === 'success' && args.secretRef === ref && args.selector === 'input[readonly]') {
              await setSecretAsync(ref, issued);
              return ok({ operation: 'capture', secretRef: ref, site: 'https://console.tailscale.com' });
            }
            return Response.json({ ok: false, error: issued });
          },
        });
        const result = await runtime.run({ name: 'tailscale' }, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(JSON.stringify(result).includes(issued), false);
        assert.equal(result.ok, fault === 'success');
        assert.deepEqual(result.captured, fault === 'success' ? ['site:console.tailscale.com:TAILSCALE_AUTH_KEY'] : []);
        assert.equal(await getSecretAsync(ref), fault === 'success' ? issued : undefined);
        assert.deepEqual(actions, fault === 'wrong-origin' ? ['state', 'open', 'handoff', 'state', 'takeover'] : ['state', 'open', 'handoff', 'state', 'takeover', 'capture']);
        ctx.recorder.event('tailscale-replay', { fault, ok: result.ok, actions });
      }
      await proveCredentialRecipes(ctx);
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally {
      setDesktopBrowserDeps(null);
      old ? setElanousConfigDir(old, source) : resetElanousConfigDir();
      useBackend(backend);
    }
  },
}];
