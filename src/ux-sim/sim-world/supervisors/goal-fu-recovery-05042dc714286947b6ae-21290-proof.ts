import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleQuickFind, handleQuickOpen } from '../../../nexus/api/quick-find.js';
import { localEntrySource, oneBox, paletteSource } from '../../../one-box/index.js';
import { findQuickLocal, openQuickLocal, QuickRefused } from '../../../../apps/pwa/src/lib/quick-client.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-05042DC714286947B6AE-21290-PROOF',
    title: 'Box finds programs and files by name, refuses hidden/key paths, opens locally or offers on phone, and keeps other rows on search timeout',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'person-computer');
      const appsDir = join(root, 'Applications');
      const docsDir = join(root, 'Documents');
      const sshDir = join(docsDir, '.ssh');
      const gitDir = join(docsDir, '.git');
      mkdirSync(appsDir, { recursive: true });
      mkdirSync(sshDir, { recursive: true });
      mkdirSync(gitDir, { recursive: true });

      const appPath = join(appsDir, 'CalculatorPro.app');
      const filePath = join(docsDir, 'ProjectNotes.md');
      const sshKeyPath = join(sshDir, 'id_rsa');
      const pemPath = join(docsDir, 'deploy.pem');
      const gitConfigPath = join(gitDir, 'config');
      writeFileSync(appPath, '');
      writeFileSync(filePath, '# Notes');
      writeFileSync(sshKeyPath, 'PRIVATE KEY');
      writeFileSync(pemPath, 'PEM KEY');
      writeFileSync(gitConfigPath, '[core]');

      const openedLocally: string[] = [];
      let simulateSlowSearch = false;

      const client = new DaemonClient({ baseUrl: '', token: '', provider: '' });
      client.fetchResponse = async (path, init) => {
        const url = new URL(`http://127.0.0.1${path}`);
        if (url.pathname === '/v1/quick/find') {
          return handleQuickFind(new Request(url.toString(), { method: 'GET' }), {
            baseDir: root,
            programDirs: [appsDir],
            fileDirs: [docsDir],
            // not-policy: fast synthetic timeout to prove E1 inside the sim scene
            timeoutMs: simulateSlowSearch ? 10 : 500,
            systemSearch: async () => {
              if (simulateSlowSearch) {
                return await new Promise(() => { /* intentionally stalls to trigger E1 timeout */ });
              }
              return [
                { kind: 'file', name: 'id_rsa', path: sshKeyPath, detail: sshKeyPath },
                { kind: 'file', name: 'deploy.pem', path: pemPath, detail: pemPath },
                { kind: 'file', name: 'config', path: gitConfigPath, detail: gitConfigPath },
              ];
            },
          });
        }
        if (url.pathname === '/v1/quick/open') {
          return handleQuickOpen(
            new Request(url.toString(), { method: 'POST', headers: init?.headers, body: init?.body }),
            { baseDir: root, openPath: async (p) => { openedLocally.push(p); } },
          );
        }
        return Response.json({ error: 'not-found' }, { status: 404 });
      };

      // U1 + C1 (Computer): three names typed on the computer (program, file, key)
      const compProg = await findQuickLocal(client, 'CalculatorPro');
      assert.equal(compProg.items.length, 1);
      assert.equal(compProg.items[0]!.kind, 'program');
      assert.equal(compProg.items[0]!.path, appPath);

      const compRows = oneBox('CalculatorPro', [
        paletteSource([{ label: 'Home', route: '/' }], [], [], []),
        localEntrySource(compProg.items),
      ], 10, 'Ask AI');
      const progRow = compRows.find(r => r.kind === 'program');
      assert.ok(progRow && progRow.action.type === 'open-local', 'C1 expected program row in oneBox');

      const openCompProg = await openQuickLocal(client, progRow.action.path, 'program', false);
      assert.deepEqual(openCompProg, {
        ok: true,
        opened: true,
        where: 'local',
        path: appPath,
        name: 'CalculatorPro.app',
        said: 'Opened on this computer.',
      });
      assert.deepEqual(openedLocally, [appPath]);

      // U1 + C1 (Phone): program, file, and key typed on the phone; phone gets an offer, then confirms
      const phoneFile = await findQuickLocal(client, 'ProjectNotes');
      assert.equal(phoneFile.items.length, 1);
      assert.equal(phoneFile.items[0]!.kind, 'file');
      assert.equal(phoneFile.items[0]!.path, filePath);

      const phoneOffer = await openQuickLocal(client, filePath, 'file', true, false);
      assert.deepEqual(phoneOffer, {
        ok: true,
        offered: true,
        where: 'computer',
        path: filePath,
        name: 'ProjectNotes.md',
        said: 'Open on your computer?',
      });
      assert.deepEqual(openedLocally, [appPath]);

      const phoneConfirmed = await openQuickLocal(client, filePath, 'file', true, true);
      assert.equal(phoneConfirmed.ok, true);
      assert.equal('opened' in phoneConfirmed && phoneConfirmed.opened, true);
      assert.deepEqual(openedLocally, [appPath, filePath]);

      // C2: Hidden folders and key files are never offered or opened
      for (const secretQuery of ['id_rsa', 'deploy', 'config']) {
        const res = await findQuickLocal(client, secretQuery);
        assert.deepEqual(res.items, [], `C2 expected no results for ${secretQuery}`);
      }
      await assert.rejects(
        () => openQuickLocal(client, sshKeyPath, 'file', false),
        (err: unknown) => err instanceof QuickRefused && err.code === 'hidden-or-key-refused',
      );
      const directHiddenRes = await handleQuickOpen(
        new Request('http://127.0.0.1/v1/quick/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: pemPath, kind: 'file' }),
        }),
        { baseDir: root, openPath: async (p) => { openedLocally.push(p); } },
      );
      assert.equal(directHiddenRes.status, 403);
      assert.deepEqual(openedLocally, [appPath, filePath]);

      // E1: System search stalls -> timedOut is true, other rows still come
      simulateSlowSearch = true;
      const timedOutRes = await findQuickLocal(client, 'Home');
      assert.equal(timedOutRes.timedOut, true);
      const fallbackRows = oneBox('Home', [
        paletteSource([{ label: 'Home', route: '/' }], [], [], []),
        localEntrySource(timedOutRes.items),
      ], 10, 'Ask AI');
      assert.ok(fallbackRows.some(r => r.action.type === 'route' && r.action.href === '/' && r.title === 'Home'), 'E1 expected other rows to still come on search timeout');

      ctx.recorder.event('GOAL-FU-RECOVERY-05042DC714286947B6AE-21290-PROOF.checked', {
        openedLocallyCount: openedLocally.length,
        phoneOffered: true,
        hiddenBlocked: 3,
        timeoutFallbackKeptOtherRows: true,
      });
      return { ok: true };
    },
  },
];
