import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadRoomPolicy, roomTick } from '../../../guardian/host-room.js';
import { processText, testFoldersCommand } from '../../../kit/reap/test-folders.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { readResourceLedger, recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { readFileSync } from 'node:fs';
import { openDeletionList } from '../../../kit/reap/listed-first.js';
import { loadTestFolderPolicy, runTestFolders } from '../../../kit/reap/test-folders.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-TMP-CLEANED', title: 'Ended body test folders go while live runs and results stay',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'instance'), runs = join(root, 'elans/runs');
      const ended = join(runs, 'ended-run/bodies/one'), live = join(runs, 'live-run/bodies/two');
      const sim = 'tmp/simkit/simkit-20261223010203-77';
      const old = new Date('2020-01-01T00:00:00Z'), now = Date.parse('2026-12-24T00:00:00Z');
      const put = (body: string, path: string, content: string) => {
        const file = join(body, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content);
      };
      put(ended, `${sim}/simkit-receipt.json`, '{"result":"saved"}');
      put(ended, `${sim}/universe/data`, 'discard');
      put(ended, 'tmp/elanous-test-repo/.git/HEAD', 'ref');
      put(ended, 'tmp/elanous-test-repo/.git/config', 'url = https://github.com/example/project');
      put(ended, 'tmp/elanous-test-login/auth.json', '{\"token\":\"keep\"}');
      put(ended, 'tmp/other-name/data', 'keep');
      put(ended, 'artifacts/result', 'keep');
      put(ended, 'goal.md', 'keep');
      put(live, 'tmp/elanous-test-live/data', 'keep');
      put(live, 'tmp/elanous-test-live-two/data', 'keep');
      const other = join(ctx.universeRoot, 'other-instance');
      const sentinel = join(other, 'elans/runs/untouched/bodies/b/tmp/elanous-test-sentinel/data');
      mkdirSync(dirname(sentinel), { recursive: true }); writeFileSync(sentinel, 'keep');
      const age = (dir: string) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const path = join(dir, e.name); if (e.isDirectory()) age(path); else utimesSync(path, old, old);
        }
        utimesSync(dir, old, old);
      };
      age(runs); age(other);
      const policy = { ...loadTestFolderPolicy(), roots: [], work_roots: [], sim_roots: [] };
      const deps = (time: number, inUse: () => string) => ({ now: () => time, uid: process.getuid!(), inUse, freeBytes: () => 0 });
      const blind = runTestFolders({ apply: true, policy, stateRoot: root }, deps(now, () => { throw Error('unreadable'); }));
      assert.equal(blind.removed, 0);
      assert.ok(blind.refused);
      assert.ok(existsSync(join(ended, sim, 'universe/data')));
      const listing = join(root, 'listed.json'), first = openDeletionList(listing, new Date(now), 60);
      const listed = runTestFolders({ apply: true, policy, stateRoot: root, list: first }, deps(now, () => join(live, 'tmp/elanous-test-live')));
      first.save();
      assert.equal(listed.removed, 0);
      assert.ok(existsSync(join(ended, sim, 'universe/data')));
      const later = now + 60 * 60_000, next = openDeletionList(listing, new Date(later), 60);
      const cleaned = runTestFolders({ apply: true, policy, stateRoot: root, list: next }, deps(later, () => join(live, 'tmp/elanous-test-live')));
      next.save();
      assert.equal(cleaned.removed, 1);
      assert.deepEqual(readdirSync(join(ended, sim)), ['simkit-receipt.json']);
      for (const [path, content] of [[`${sim}/simkit-receipt.json`, '{"result":"saved"}'],
        ['tmp/other-name/data', 'keep'], ['artifacts/result', 'keep'], ['goal.md', 'keep']]) {
        const observed = readFileSync(join(ended, path!), 'utf8');
        assert.equal(observed, content, `ended body ${path}: expected ${JSON.stringify(content)}, observed ${JSON.stringify(observed)}`);
      }
      for (const path of [join(ended, 'tmp/elanous-test-repo/.git/config'), join(ended, 'tmp/other-name/data'),
        join(ended, 'artifacts/result'), join(ended, 'goal.md'), join(ended, 'tmp/elanous-test-login/auth.json'),
        join(live, 'tmp/elanous-test-live/data'), join(live, 'tmp/elanous-test-live-two/data'), sentinel]) assert.ok(existsSync(path));
      assert.equal(cleaned.kept['repository with a GitHub remote'], 1);
      assert.equal(cleaned.kept['in use'], 2);
      assert.equal(cleaned.kept['login or key file'], 1);
      // A separate remote machine runs the shipped command when roomTick dispatches it. The transport
      // models completion of a detached turn, but the pass, list and receipt are product code.
      const remote = join(ctx.universeRoot, 'remote-instance');
      const remoteEnded = join(remote, 'elans/runs/ended-run/bodies/one');
      const remoteLive = join(remote, 'elans/runs/live-run/bodies/two');
      put(remoteEnded, `${sim}/simkit-receipt.json`, '{"result":"saved"}');
      put(remoteEnded, `${sim}/universe/data`, 'discard');
      put(remoteEnded, 'tmp/elanous-test-repo/.git/HEAD', 'ref');
      put(remoteEnded, 'tmp/elanous-test-repo/.git/config', 'url = https://github.com/example/project');
      put(remoteEnded, 'tmp/elanous-test-login/auth.json', '{"token":"keep"}');
      put(remoteEnded, 'tmp/other-name/data', 'keep');
      put(remoteEnded, 'artifacts/result', 'keep');
      put(remoteEnded, 'goal.md', 'keep');
      put(remoteLive, 'tmp/elanous-test-live/data', 'keep');
      put(remoteLive, 'tmp/elanous-test-live-two/data', 'keep');
      age(join(remote, 'elans/runs'));
      const ledger = join(ctx.universeRoot, 'remote-ledger.jsonl'), host = 'sim-mac';
      recordWorldEventsWith(ledger, () => [{ event: 'world-actor' as const, at: new Date(now).toISOString(), by: 'sim',
        actor: { id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, host, meta: { health: 'healthy', ncpu: 8, tags: ['role:gate', 'os:darwin'] } } }]);
      const hosts = resolveFacts({ actors: foldWorld(readResourceLedger(ledger), new Date(now)).actors, now: new Date(now), ledger: null, policy: null }).hosts;
      const roomRoot = join(ctx.universeRoot, 'room'), roomFile = join(roomRoot, 'loop-agents/heal/room.json');
      const shipped = loadRoomPolicy();
      let calls = 0;
      const tick = async (time: number) => roomTick(roomRoot, { hosts, ledger, now: () => new Date(time), hqHost: 'sim-hq',
        policy: { ...shipped, clean: 0, clean_host: '', test_folders_host: host }, ssh: async (_host, script) => {
          if (script.includes('--test-folders')) {
            assert.equal(script, 'bash -lc "eln hand workspace gc --test-folders --last --detach --json"');
            calls++;
            let output = '';
            const write = process.stdout.write;
            try {
              process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true; }) as typeof process.stdout.write;
              await testFoldersCommand({ apply: true, json: true }, { stateRoot: remote, policy,
                deps: { now: () => time, uid: process.getuid!(), inUse: () => processText(() => ({ status: 0, stdout: 'process live-run' })), freeBytes: () => 0 } });
            } finally { process.stdout.write = write; }
            const receipt = JSON.parse(output);
            return { status: 0, stdout: JSON.stringify({ schema: 'test-folders-answer/1', started: true, last: receipt }), stderr: '', startMs: time, endMs: time };
          }
          const gb = 2 ** 20;
          return { status: 0, stdout: `FREE ${900 * gb}\nAVAIL ${40 * gb}\nTOTAL ${990 * gb}\nRAM ${64 * gb}\nSWAP 0\n`, stderr: '', startMs: time, endMs: time };
        } });
      await tick(now);
      assert.equal(calls, 1, 'first room tick dispatches test folders to the local macOS host');
      assert.ok(existsSync(join(remoteEnded, sim, 'universe/data')), 'first pass only lists');
      const after = now + (shipped.test_folders_every_min + 60) * 60_000;
      await tick(after);
      assert.equal(calls, 2, 'later room tick dispatches the real pass');
      const turn = JSON.parse(readFileSync(roomFile, 'utf8')).tests[host];
      assert.equal(turn.last.removed, 1, 'remote pass removes the ended body test folder');
      assert.equal(turn.last.kept['in use'], 2, 'live run pins both of its test folders');
      assert.equal(turn.last.kept['repository with a GitHub remote'], 1);
      assert.equal(turn.last.kept['login or key file'], 1);
      assert.deepEqual(readdirSync(join(remoteEnded, sim)), ['simkit-receipt.json']);
      for (const [path, content] of [[`${sim}/simkit-receipt.json`, '{"result":"saved"}'],
        ['tmp/other-name/data', 'keep'], ['artifacts/result', 'keep'], ['goal.md', 'keep']]) {
        const observed = readFileSync(join(remoteEnded, path!), 'utf8');
        assert.equal(observed, content, `remote ended body ${path}: expected ${JSON.stringify(content)}, observed ${JSON.stringify(observed)}`);
      }
      for (const path of [join(remoteEnded, 'tmp/elanous-test-repo/.git/config'), join(remoteEnded, 'tmp/other-name/data'),
        join(remoteEnded, 'artifacts/result'), join(remoteEnded, 'goal.md'), join(remoteEnded, 'tmp/elanous-test-login/auth.json'),
        join(remoteLive, 'tmp/elanous-test-live/data'), join(remoteLive, 'tmp/elanous-test-live-two/data'), sentinel]) assert.ok(existsSync(path));
      ctx.recorder.event('body.tmp.cleaned', { removed: cleaned.removed, kept: cleaned.kept, refused: !!blind.refused });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
