// GOAL-SECURITY-FU-48985-PROOF — Security review and synthetic credential recipe replay for PR #48985
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

const RECIPE_YAML = [
  'schema: recipe@1',
  'kind: credential',
  'steps:',
  '  - verb: open',
  '    url: https://issuer.invalid/issue',
  '  - verb: fill',
  '    secretRef: site:issuer.invalid:password',
  '    selector: "#password"',
  '  - verb: handoff',
  '  - verb: capture',
  '    secretRef: site:issuer.invalid:API_KEY',
  '    selector: "#issued"',
  '',
].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SECURITY-FU-48985-PROOF',
    title: 'Security review and synthetic credential recipe replay for PR #48985',
    async run(ctx) {
      const old = getElanousConfigDirOverride();
      const source = getElanousConfigDirOverrideSource();
      const backend = currentBackendId();
      const root = mkdtempSync(join(ctx.universeRoot, 'sec-fu-48985-'));
      const password = randomUUID();
      const issued = randomUUID();
      const passwordRef = 'site:issuer.invalid:password';
      const keyRef = 'site:issuer.invalid:API_KEY';
      const origin = 'https://issuer.invalid';
      const url = `${origin}/issue`;

      try {
        setElanousConfigDir(root);
        useBackend('file');
        await setSecretAsync(passwordRef, password);

        const recipeDir = join(root, 'recipes', 'credentials');
        mkdirSync(recipeDir, { recursive: true });
        writeFileSync(join(recipeDir, 'issue.yaml'), RECIPE_YAML);

        const recipeRt = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_credential_recipe');
        const stateRt = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_state');
        assert.ok(recipeRt && stateRt, 'desktop browser runtimes must be registered');

        // 1. Happy path + mid-recipe bridge discovery replacement stays pinned to original token.
        for (const mode of ['success', 'bridge-replaced'] as const) {
          const actions: string[] = [];
          let bridgeReads = 0;
          setDesktopBrowserDeps({
            home: () => root,
            readDir: () => ['browser-bridge.json'],
            readText: () => JSON.stringify({ port: 4321, token: bridgeReads++ === 0 ? 'original' : 'rogue' }),
            fetchImpl: async (path, init) => {
              const op = new URL(path).pathname.split('/').pop()!;
              const args = JSON.parse(String(init.body));
              const auth = new Headers(init.headers).get('authorization');
              assert.equal(auth, 'Bearer original', 'bridge must remain pinned to negotiated token');
              actions.push(op);
              const ok = (facts: object) => Response.json({ ok: true, title: issued, output: password, ...facts });
              if (op === 'state' && args.credentialRecipe) return ok({ captureSupported: true, handoff: { mode: 'idle' } });
              if (op === 'open') return ok({ url: mode === 'bridge-replaced' ? origin : url, loading: false });
              if (op === 'fill') return ok({ operation: 'fill', secretRef: passwordRef, site: origin });
              if (op === 'handoff') return ok({ handoff: { mode: 'handed-off' } });
              if (op === 'state') return ok({ handoff: { mode: 'returned' } });
              if (op === 'takeover') return ok({ url: origin, handoff: { mode: 'agent' } });
              if (op === 'capture') {
                await setSecretAsync(keyRef, issued);
                return ok({ operation: 'capture', secretRef: keyRef, site: origin });
              }
              return Response.json({ ok: false });
            },
          });
          const res = await recipeRt.run({ name: 'issue' }, { surface: 'mcp' }) as Record<string, unknown>;
          assert.equal(res.ok, true, `${mode} should succeed`);
          assert.deepEqual(res.captured, [keyRef]);
          assert.equal(JSON.stringify(res).includes(password), false, 'password value must never appear in response');
          assert.equal(JSON.stringify(res).includes(issued), false, 'issued secret value must never appear in response');
          assert.equal(await getSecretAsync(keyRef), issued);
          assert.deepEqual(actions, ['state', 'open', 'fill', 'handoff', 'state', 'takeover', 'capture']);
          ctx.recorder.event('sec48985.replay', { case: mode, ok: res.ok, actions });
        }

        // 2. Origin/redirect/receipt mismatches are refused without leaking or writing.
        for (const fault of ['redirect', 'wrong-port', 'wrong-capture-site'] as const) {
          const actions: string[] = [];
          const freshKeyRef = `site:issuer.invalid:API_KEY_${fault.replace(/-/g, '_')}`;
          writeFileSync(join(recipeDir, `fault-${fault}.yaml`), RECIPE_YAML.replace(keyRef, freshKeyRef));
          setDesktopBrowserDeps({
            home: () => root,
            readDir: () => ['browser-bridge.json'],
            readText: () => JSON.stringify({ port: 4321, token: 'original' }),
            fetchImpl: async (path, init) => {
              const op = new URL(path).pathname.split('/').pop()!;
              const args = JSON.parse(String(init.body));
              actions.push(op);
              const ok = (facts: object) => Response.json({ ok: true, title: issued, ...facts });
              if (op === 'state' && args.credentialRecipe) return ok({ captureSupported: true, handoff: { mode: 'idle' } });
              if (op === 'open') {
                return ok({
                  loading: false,
                  url: fault === 'redirect' ? `${origin}/other` : fault === 'wrong-port' ? `${origin}:8443` : url,
                });
              }
              if (op === 'fill') return ok({ operation: 'fill', secretRef: passwordRef, site: origin });
              if (op === 'handoff') return ok({ handoff: { mode: 'handed-off' } });
              if (op === 'state') return ok({ handoff: { mode: 'returned' } });
              if (op === 'takeover') return ok({ url: origin, handoff: { mode: 'agent' } });
              if (op === 'capture') return ok({ operation: 'capture', secretRef: freshKeyRef, site: 'https://evil.invalid' });
              return Response.json({ ok: false });
            },
          });
          const res = await recipeRt.run({ name: `fault-${fault}` }, { surface: 'mcp' }) as Record<string, unknown>;
          assert.equal(res.ok, false, `${fault} must be refused`);
          assert.equal(res.code, 'step-refused');
          assert.deepEqual(res.captured, []);
          assert.equal(await getSecretAsync(freshKeyRef), undefined);
          assert.equal(JSON.stringify(res).includes(issued), false);
          ctx.recorder.event('sec48985.fault', { case: fault, code: res.code, actions });
        }

        // 3. Invalid recipes (path traversal, symlink, non-HTTPS, non-password fill) fail before any bridge call.
        const bridgeCalls: string[] = [];
        setDesktopBrowserDeps({
          home: () => root,
          readDir: () => ['browser-bridge.json'],
          readText: () => JSON.stringify({ port: 4321, token: 'original' }),
          fetchImpl: async (path) => {
            bridgeCalls.push(path);
            return Response.json({ ok: false });
          },
        });
        symlinkSync(join(recipeDir, 'issue.yaml'), join(recipeDir, 'symlinked.yaml'));
        writeFileSync(join(recipeDir, 'http-only.yaml'), RECIPE_YAML.replace('https://issuer.invalid/issue', 'http://issuer.invalid/issue'));
        writeFileSync(join(recipeDir, 'bad-fill.yaml'), RECIPE_YAML.replace('site:issuer.invalid:password', 'site:issuer.invalid:OTHER'));
        for (const badName of ['../issue', 'symlinked', 'http-only', 'bad-fill']) {
          const res = await recipeRt.run({ name: badName }, { surface: 'mcp' }) as Record<string, unknown>;
          assert.equal(res.ok, false);
          assert.equal(res.code, 'invalid-recipe', `${badName} must fail validation`);
          assert.equal(res.step, 0);
        }
        assert.equal(bridgeCalls.length, 0, 'invalid recipes must not contact the desktop bridge');

        // 4. Legacy bridge without captureSupported is refused before any step.
        setDesktopBrowserDeps({
          home: () => root,
          readDir: () => ['browser-bridge.json'],
          readText: () => JSON.stringify({ port: 4321, token: 'original' }),
          fetchImpl: async () => Response.json({ ok: true, captureSupported: false, handoff: { mode: 'idle' } }),
        });
        const legacyRes = await recipeRt.run({ name: 'issue' }, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(legacyRes.ok, false);
        assert.equal(legacyRes.code, 'vault-handles-unavailable');

        // 5. E1: Unrelated desktop_browser_state call keeps its existing behavior.
        setDesktopBrowserDeps({
          home: () => root,
          readDir: () => ['browser-bridge.json'],
          readText: () => JSON.stringify({ port: 4321, token: 'original' }),
          fetchImpl: async (_path, init) => {
            const args = JSON.parse(String(init.body));
            assert.equal(args.credentialRecipe, undefined);
            return Response.json({ ok: true, url: 'https://example.invalid', title: 'Example', handoff: { mode: 'idle' } });
          },
        });
        const stateRes = await stateRt.run({}, { surface: 'mcp' }) as Record<string, unknown>;
        assert.equal(stateRes.ok, true);
        assert.equal(stateRes.url, 'https://example.invalid');

        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
        return { ok: true };
      } catch (error) {
        return { ok: false, diff: String(error) };
      } finally {
        setDesktopBrowserDeps(null);
        old ? setElanousConfigDir(old, source) : resetElanousConfigDir();
        useBackend(backend);
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
