import { afterEach, beforeEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';

const example = readFileSync(join(import.meta.dir, 'fake-issuance.yaml'), 'utf8');
const url = 'https://issuer.invalid/issue';
const passwordRef = 'site:issuer.invalid:password', keyRef = 'site:issuer.invalid:API_KEY';
const password = randomUUID(), issued = randomUUID();
let root: string, file: string;
let restore: () => void;
const actions: string[] = [];

beforeEach(async () => {
  const old = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), backend = currentBackendId();
  restore = () => {
    old ? setElanousConfigDir(old, source) : resetElanousConfigDir();
    useBackend(backend);
  };
  root = mkdtempSync(join(tmpdir(), 'credential-scene-'));
  setElanousConfigDir(root);
  useBackend('file');
  await setSecretAsync(passwordRef, password);
  const dir = join(root, 'recipes', 'credentials');
  mkdirSync(dir, { recursive: true });
  file = join(dir, 'issue.yaml');
  writeFileSync(file, example);
  actions.length = 0;
});

afterEach(() => {
  setDesktopBrowserDeps(null);
  restore();
  rmSync(root, { recursive: true, force: true });
});

async function scene(fault = '', name = 'issue') {
  let filled = false, handed = false, returned = false;
  // Synthetic desktop events at the HTTP boundary. Only the fake desktop can read and write vault values.
  setDesktopBrowserDeps({
    home: () => root, readDir: () => ['browser-bridge.json'],
    readText: () => JSON.stringify({ port: 4321, token: 'test' }),
    fetchImpl: async (path, init) => {
      const op = new URL(path).pathname.split('/').pop()!;
      const args = JSON.parse(String(init.body));
      actions.push(op);
      const ok = (facts: object) => Response.json({ ok: true, title: issued, output: password, ...facts });
      if (op === 'state' && args.credentialRecipe) return ok({ captureSupported: fault !== 'legacy', handoff: { mode: 'idle' } });
      if (op === 'open' && args.url === url) return ok({ url });
      if (op === 'fill' && args.selector === '#password' && args.secretRef === passwordRef) {
        filled = await getSecretAsync(args.secretRef) === password;
        return ok({ operation: op, secretRef: passwordRef, site: new URL(url).origin });
      }
      if (op === 'handoff' && filled) {
        handed = true;
        return ok({ handoff: { mode: 'handed-off' } });
      }
      if (op === 'state' && handed) return ok({ handoff: { mode: fault === 'lost' ? 'idle' : 'returned' } });
      if (op === 'takeover' && handed) {
        returned = true;
        return ok({ url, handoff: { mode: 'agent' } });
      }
      if (op === 'capture' && returned && args.selector === '#issued' && args.secretRef === keyRef) {
        if (fault === 'wrong') return ok({ operation: op, secretRef: issued, site: new URL(url).origin });
        if (fault !== 'denied') {
          await setSecretAsync(args.secretRef, issued);
          return ok({ operation: op, secretRef: keyRef, site: new URL(url).origin });
        }
      }
      return Response.json({ ok: false, error: issued, output: password });
    },
  });
  const runtime = DESKTOP_BROWSER_RUNTIMES.find(rt => rt.id === 'desktop_browser_credential_recipe')!;
  const response = await runtime.run({ name }, { surface: 'mcp' }) as Record<string, unknown>;
  const wire = JSON.stringify(response);
  expect(wire.includes(password) || wire.includes(issued)).toBe(false);
  const { output, ...result } = response;
  expect(JSON.parse(String(output))).toEqual(result);
  return result;
}

test('CRED-RECIPES · issue through the MCP desktop runtime, returning only a handle', async () => {
  expect(example.match(/https?:\/\/[^\s}]+/g)).toEqual([url]);
  const outcome = await scene();
  expect(await getSecretAsync(keyRef) === issued).toBe(true);
  expect(outcome).toEqual({ ok: true, captured: [keyRef] });
  expect(actions).toEqual(['state', 'open', 'fill', 'handoff', 'state', 'takeover', 'capture']);
});

for (const fault of ['legacy', 'lost', 'denied', 'wrong']) {
  test('refuse without disclosing page or error data · ' + fault, async () => {
    expect(await scene(fault)).toMatchObject({ ok: false, captured: [] });
    expect(actions.at(-1)).toBe(['legacy', 'lost'].includes(fault) ? 'state' : 'capture');
    if (fault === 'legacy') expect(actions).toEqual(['state']);
    expect(await getSecretAsync(keyRef) === undefined).toBe(true);
  });
}

test('reject traversal, linked files, wrong hosts, raw values and extra verbs before acting', async () => {
  writeFileSync(join(root, 'recipes', 'outside.yaml'), example);
  symlinkSync(join(root, 'recipes', 'outside.yaml'), join(root, 'recipes', 'credentials', 'link.yaml'));
  for (const name of ['../outside', 'link']) expect((await scene('', name)).ok).toBe(false);
  for (const invalid of [example.replace(keyRef, 'site:other.invalid:key'), example + '  - verb: screenshot',
    example.replace('verb: fill', 'verb: fill, value: ' + password), example + '  - [' + issued]) {
    writeFileSync(file, invalid);
    expect((await scene()).code).toBe('invalid-recipe');
  }
  expect(actions).toEqual([]);
});
