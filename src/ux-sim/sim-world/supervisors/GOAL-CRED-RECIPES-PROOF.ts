import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runCredentialSetupRecipe, writeCredentialSetupRecipes } from '../../../setup/credential-recipes.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

// All values are generated in the isolated universe, never service credentials.
export async function proveCredentialRecipes(ctx: SimWorldScenarioContext) {
  const old = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
  const root = mkdtempSync(join(ctx.universeRoot, 'credential-recipes-'));
  const password = randomUUID(), issued = randomUUID();
  const passwordRef = 'site:issuer.invalid:password', keyRef = 'site:issuer.invalid:API_KEY';
  const url = 'https://issuer.invalid/issue';
  const cwd = process.cwd();
  try {
    setElanousConfigDir(root);
    useBackend('file');
    await setSecretAsync(passwordRef, password);
    const dir = join(root, 'recipes', 'credentials');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'issue.yaml'), readFileSync(join(import.meta.dir, 'fake-issuance.yaml')));

    // A separate checkout and user config model the setup boundary without real credentials.
    const checkout = join(root, 'checkout');
    mkdirSync(checkout);
    execFileSync('git', ['init', '-q', checkout]);
    process.chdir(checkout);
    const recipeFile = writeCredentialSetupRecipes();
    assert.equal(recipeFile, join(dir, 'services.json'), 'recipes must be materialized in user config');
    const recipes = JSON.parse(readFileSync(recipeFile, 'utf8'));
    const services = ['grok', 'tailscale', 'github', 'codex'] as const;
    assert.equal(recipes.schema, 'credential-setup-recipes@1');
    assert.deepEqual(recipes.recipes, services.map(service => ({
      schema: 'credential-setup-recipe@1', service,
      steps: [{ id: 'store', service, secretId: `service:${service}` }],
    })));
    const values = services.map(() => randomUUID());
    for (const [index, service] of services.entries()) {
      const value = values[index]!;
      const receipt = await runCredentialSetupRecipe(service, value);
      assert.deepEqual(receipt, { ok: true, service, secretId: `service:${service}`, stored: true }, `${service} setup receipt`);
      assert.equal(await getSecretAsync(`service:${service}`), value, `${service} value in user-scoped store`);
      assert.equal(JSON.stringify(receipt).includes(value), false, `${service} value absent from receipt`);
      assert.equal(readFileSync(recipeFile, 'utf8').includes(value), false, `${service} value absent from recipes`);
    }
    // Include untracked files as well as tracked files, including ignored files, in the checkout check.
    execFileSync('git', ['-C', checkout, 'add', '-f', '--all']);
    const staged = execFileSync('git', ['-C', checkout, 'diff', '--cached', '--binary'], { encoding: 'utf8' });
    for (const value of values) assert.equal(staged.includes(value), false, 'service value absent from git');

    // Four failure cases exercise the same live entry as the successful issuance.
    for (const fault of ['legacy', 'lost', 'denied', 'wrong', 'success'] as const) {
      const actions: string[] = [];
      let filled = false, handed = false, returned = false;
      setDesktopBrowserDeps({
        home: () => root, readDir: () => ['browser-bridge.json'],
        readText: () => JSON.stringify({ port: 4321, token: 'synthetic' }),
        fetchImpl: async (path, init) => {
          const op = new URL(path).pathname.split('/').pop()!;
          const args = JSON.parse(String(init.body));
          actions.push(op);
          const ok = (facts: object) => Response.json({ ok: true, title: issued, output: password, ...facts });
          if (op === 'state' && args.credentialRecipe) return ok({ captureSupported: fault !== 'legacy', handoff: { mode: 'idle' } });
          if (op === 'open' && args.url === url) return ok({ url });
          if (op === 'fill' && args.selector === '#password' && args.secretRef === passwordRef) {
            filled = await getSecretAsync(passwordRef) === password;
            return ok({ operation: 'fill', secretRef: passwordRef, site: 'https://issuer.invalid' });
          }
          if (op === 'handoff' && filled) { handed = true; return ok({ handoff: { mode: 'handed-off' } }); }
          if (op === 'state' && handed) return ok({ handoff: { mode: fault === 'lost' ? 'idle' : 'returned' } });
          if (op === 'takeover' && handed) { returned = true; return ok({ url, handoff: { mode: 'agent' } }); }
          if (op === 'capture' && returned && args.selector === '#issued' && args.secretRef === keyRef) {
            if (fault === 'wrong') return ok({ operation: 'capture', secretRef: issued, site: 'https://issuer.invalid' });
            if (fault !== 'denied') {
              await setSecretAsync(keyRef, issued);
              return ok({ operation: 'capture', secretRef: keyRef, site: 'https://issuer.invalid' });
            }
          }
          return Response.json({ ok: false, error: issued, output: password });
        },
      });
      const runtime = DESKTOP_BROWSER_RUNTIMES.find(rt => rt.id === 'desktop_browser_credential_recipe');
      assert.ok(runtime, 'credential recipe entry must be registered');
      const response = await runtime.run({ name: 'issue' }, { surface: 'mcp' }) as Record<string, unknown>;
      const { output, ...result } = response;
      assert.deepEqual(JSON.parse(String(output)), result);
      assert.equal(JSON.stringify(response).includes(password), false);
      assert.equal(JSON.stringify(response).includes(issued), false);
      if (fault === 'success') {
        assert.deepEqual(result, { ok: true, captured: ['site:issuer.invalid:API_KEY'] });
        assert.equal(await getSecretAsync(keyRef), issued);
        assert.deepEqual(actions, ['state', 'open', 'fill', 'handoff', 'state', 'takeover', 'capture']);
      } else {
        assert.equal(result.ok, false, fault);
        assert.deepEqual(result.captured, [], fault);
        assert.equal(await getSecretAsync(keyRef), undefined, fault);
        assert.deepEqual(actions, fault === 'legacy' ? ['state'] : fault === 'lost'
          ? ['state', 'open', 'fill', 'handoff', 'state']
          : ['state', 'open', 'fill', 'handoff', 'state', 'takeover', 'capture'], fault);
      }
      ctx.recorder.event('credential-recipe.case', { fault, result: result.ok, actions });
    }
  } finally {
    process.chdir(cwd);
    setDesktopBrowserDeps(null);
    old ? setElanousConfigDir(old, source) : resetElanousConfigDir();
    useBackend(backend);
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CRED-RECIPES-PROOF',
  title: 'Credential recipe issuance and refusal through the desktop runtime',
  async run(ctx) {
    try { await proveCredentialRecipes(ctx); return { ok: true }; }
    catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
