import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { parse } from 'yaml';

const example = readFileSync(join(import.meta.dir, 'fake-issuance.yaml'), 'utf8');
const [open, fill, , capture] = parse(example).steps;
const origin = new URL(open.url).origin;

for (const scenario of ['protected', 'replacement', 'redirect', 'wrong-origin']) {
  test('credential recipe bridge · ' + scenario, async () => {
    const old = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const root = mkdtempSync(join(tmpdir(), 'recipe-bridge-'));
    const actions: string[] = [];
    try {
      setElanousConfigDir(root);
      const dir = join(root, 'recipes', 'credentials');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'issue.yaml'), example);
      setDesktopBrowserDeps({
        home: () => root, readDir: () => ['browser-bridge.json'],
        readText: () => JSON.stringify({ port: 4321, token: scenario === 'replacement' && actions.length ? 'new' : 'original' }),
        fetchImpl: async (path, init) => {
          const op = new URL(path).pathname.split('/').pop()!;
          const args = JSON.parse(String(init.body));
          const token = new Headers(init.headers).get('authorization');
          actions.push(token === 'Bearer original' ? op : 'unnegotiated');
          const ok = (facts: object) => Response.json({ ok: true, ...facts });
          if (op === 'state') return ok({ captureSupported: true, handoff: { mode: args.credentialRecipe ? 'idle' : 'returned' } });
          // Protected pageFacts redacts the path on both open and takeover.
          if (op === 'open') return ok({ loading: false, url: scenario === 'redirect' ? origin + '/other'
            : scenario === 'wrong-origin' ? origin + ':8443' : scenario === 'replacement' ? open.url : origin });
          if (op === 'handoff') return ok({ handoff: { mode: 'handed-off' } });
          if (op === 'takeover') return ok({ url: origin, handoff: { mode: 'agent' } });
          return ok({ operation: op, site: origin, secretRef: op === 'fill' ? fill.secretRef : capture.secretRef });
        },
      });
      const runtime = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_credential_recipe')!;
      const result = await runtime.run({ name: 'issue' }, { surface: 'mcp' });
      if (scenario === 'redirect' || scenario === 'wrong-origin') {
        expect(actions).toEqual(['state', 'open']);
        expect(result).toMatchObject({ ok: false, code: 'step-refused', step: 1 });
      } else {
        expect(actions).toEqual(['state', 'open', 'fill', 'handoff', 'state', 'takeover', 'capture']);
        expect(result).toMatchObject({ ok: true, captured: [capture.secretRef] });
      }
    } finally {
      setDesktopBrowserDeps(null);
      old ? setElanousConfigDir(old, source) : resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
