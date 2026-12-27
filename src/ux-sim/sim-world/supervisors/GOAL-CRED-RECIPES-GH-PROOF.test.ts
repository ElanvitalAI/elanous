import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { currentBackendId, getSecretAsync, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';

// Fictional service facts only: real GitHub recipes belong in the user's config directory.
const world = parse(readFileSync(join(import.meta.dir, 'cred-recipes-gh-world.yaml'), 'utf8'));
const pinned = JSON.parse(readFileSync(join(import.meta.dir,
  '../../worlds/expect/supervisors/GOAL-CRED-RECIPES-GH-PROOF.json'), 'utf8'));

for (const fault of ['none', 'approval-lost', 'capture-denied', 'wrong-receipt', 'desktop-unavailable']) {
  test('CRED-RECIPES-GH: sign in, approve issuance and capture a handle · ' + fault, async () => {
    expect(pinned.entries['supervisors/GOAL-CRED-RECIPES-GH-PROOF'].expect).toBe('green');
    const old = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const backend = currentBackendId();
    const root = mkdtempSync(join(tmpdir(), 'cred-recipes-gh-'));
    const password = randomUUID(), issued = randomUUID();
    const actions: string[] = [], audit: unknown[] = [];
    let activeUrl = '', filled = false, handoffs = 0, approved = false;
    const origin = new URL(world.loginUrl).origin;
    try {
      setElanousConfigDir(root);
      useBackend('file');
      await setSecretAsync(world.passwordRef, password);
      const dir = join(root, 'recipes', 'credentials');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'github.yaml'), stringify({
        schema: 'recipe@1', kind: 'credential', steps: [
          { verb: 'open', url: world.loginUrl },
          { verb: 'fill', secretRef: world.passwordRef, selector: world.passwordSelector },
          { verb: 'handoff' },
          { verb: 'open', url: world.issueUrl },
          // The person selects repository permissions, expiry and submits issuance.
          { verb: 'handoff' },
          { verb: 'capture', secretRef: world.tokenRef, selector: world.tokenSelector },
        ],
      }));
      setDesktopBrowserDeps({
        home: () => root, readDir: () => fault === 'desktop-unavailable' ? [] : ['browser-bridge.json'],
        readText: () => JSON.stringify(world.bridge), audit: event => { audit.push(event); },
        fetchImpl: async (url, init) => {
          const op = new URL(url).pathname.split('/').pop()!;
          const args = JSON.parse(String(init.body));
          actions.push(op);
          // Canary fields must never escape through the real runtime's result or audit records.
          const ok = (facts: object) => Response.json({ ok: true, title: issued, output: password, ...facts });
          if (op === 'state' && args.credentialRecipe) return ok({ captureSupported: true, handoff: { mode: 'idle' } });
          if (op === 'open') {
            expect(args.url).toBe(activeUrl ? world.issueUrl : world.loginUrl);
            if (activeUrl) expect(filled && handoffs === 1).toBe(true);
            activeUrl = args.url;
            return ok({ url: origin, loading: false });
          }
          if (op === 'fill') {
            expect(args).toMatchObject({ secretRef: world.passwordRef, selector: world.passwordSelector });
            filled = await getSecretAsync(args.secretRef) === password;
            return ok({ operation: op, site: origin, secretRef: world.passwordRef });
          }
          if (op === 'handoff') {
            expect(filled).toBe(true);
            handoffs++;
            return ok({ handoff: { mode: 'handed-off' } });
          }
          if (op === 'state') return ok({ handoff: { mode: fault === 'approval-lost' && handoffs === 2 ? 'idle' : 'returned' } });
          if (op === 'takeover') {
            approved = handoffs === 2;
            return ok({ url: origin, handoff: { mode: 'agent' } });
          }
          if (op === 'capture') {
            expect(approved).toBe(true);
            expect(args).toMatchObject({ secretRef: world.tokenRef, selector: world.tokenSelector });
            if (fault === 'capture-denied') return Response.json({ ok: false, error: issued });
            if (fault === 'wrong-receipt') return ok({ operation: op, site: origin, secretRef: issued });
            await setSecretAsync(args.secretRef, issued);
            return ok({ operation: op, site: origin, secretRef: world.tokenRef });
          }
          throw new Error('Unexpected synthetic browser operation: ' + op);
        },
      });
      const runtime = DESKTOP_BROWSER_RUNTIMES.find(rt => rt.id === 'desktop_browser_credential_recipe')!;
      const result = await runtime.run({ name: 'github' }, { surface: 'mcp' });
      const serialized = JSON.stringify({ result, audit });
      expect(serialized.includes(password) || serialized.includes(issued)).toBe(false);
      if (fault === 'none') {
        expect(result).toMatchObject({ ok: true, captured: [world.tokenRef] });
        expect(await getSecretAsync(world.tokenRef)).toBe(issued);
        expect(actions).toEqual(pinned.actions);
      } else {
        expect(result).toMatchObject({ ok: false, captured: [], code: pinned.failures[fault] });
        expect(await getSecretAsync(world.tokenRef)).toBeUndefined();
        if (fault === 'approval-lost') expect(actions).not.toContain('capture');
        if (fault === 'desktop-unavailable') expect(actions).toEqual([]);
      }
    } finally {
      setDesktopBrowserDeps(null);
      useBackend(backend);
      old ? setElanousConfigDir(old, source) : resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
