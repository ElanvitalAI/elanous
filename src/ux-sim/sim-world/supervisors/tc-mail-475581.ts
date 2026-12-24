import { Database } from 'bun:sqlite';
import { existsSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { MsgStore } from '../../../msg/msg-store.js';
import { intakeOrganMail, liveOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-mail.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'test/forbid-external-effects.ts';
const args = ['--ignoreConfig', '--noEmit', '--skipLibCheck', '--target', 'esnext', '--module', 'preserve', '--moduleResolution', 'bundler', '--types', 'bun'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-475581',
  title: 'Route the standalone typing validation request',
  async run(ctx) {
    const old = spawnSync('git', ['show', '83d989:' + file], { cwd: repo, encoding: 'utf8' });
    if (old.status !== 0 || !old.stdout) return { ok: false, reason: 'Original file unavailable', diff: old.stderr };
    const original = join(ctx.universeRoot, 'original.ts');
    writeFileSync(original, old.stdout);
    symlinkSync(join(repo, 'node_modules'), join(ctx.universeRoot, 'node_modules'), 'dir');
    const check = (path: string) => spawnSync(join(repo, 'node_modules/.bin/tsgo'), [...args, path], { cwd: repo, encoding: 'utf8' });
    const before = check(original);
    const after = check(file);
    const errors = before.stdout.match(/error TS2741:/g) ?? [];
    if (before.status !== 1 || errors.length !== 2 || !before.stdout.includes("Property '__promisify__' is missing") || !before.stdout.includes("Property 'preconnect' is missing") || after.status !== 0) {
      return { ok: false, reason: 'Standalone typecheck boundary failed', diff: JSON.stringify({ before: before.stdout, beforeStatus: before.status, after: after.stdout, afterStatus: after.status, error: String(after.error) }) };
    }
    if (existsSync(join(repo, 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-TYPECHECK-83D989C55718-PROOF.test.ts'))) return { ok: false, reason: 'The specified proof file exists', diff: 'Expected the specified proof file to remain absent' };
    // Completion record (local session): the specified proof file remains absent and no PR was created.
    // Correction to msg:475581: .bun-version pins 1.5.0 (package.json supports >=1.3.5).
    // Here execFile.__promisify__ is undefined and calling it throws TypeError, but fetch.preconnect
    // remains the original native function. Never call it: the supplied mock properties are not copied
    // or used. This observation does not establish behavior on other supported Bun versions.
    const probe = spawnSync(process.execPath, ['-e', `
      import { spyOn } from 'bun:test';
      import { withoutExternalEffects } from ${JSON.stringify(join(repo, file))};
      import * as cp from 'node:child_process';
      const originalFetch = fetch.preconnect;
      let observed;
      withoutExternalEffects(() => {
        let execThrows = false;
        try { cp.execFile.__promisify__(); } catch (error) { execThrows = error instanceof TypeError; }
        observed = { version: Bun.version, fetchType: typeof fetch.preconnect,
          fetchRetained: fetch.preconnect === originalFetch,
          execType: typeof cp.execFile.__promisify__, execThrows };
      });
      let called = 0;
      const original = () => 1;
      const replacement = () => { called++; return 2; };
      const obj = { f: Object.assign(() => 0, { property: original }) };
      const spy = spyOn(obj, 'f').mockImplementation(Object.assign(() => 3, { property: replacement }));
      const retained = obj.f.property === original;
      const value = obj.f.property();
      spy.mockRestore();
      console.log(JSON.stringify({ ...observed, retained, value, called }));
    `], { cwd: repo, encoding: 'utf8' });
    let runtime: unknown;
    try { runtime = JSON.parse(probe.stdout); } catch { /* Empty or invalid output is a failure. */ }
    const expected = { version: '1.5.0', fetchType: 'function', fetchRetained: true, execType: 'undefined', execThrows: true, retained: true, value: 1, called: 0 };
    if (probe.status !== 0 || JSON.stringify(runtime) !== JSON.stringify(expected)) return { ok: false, reason: 'Runtime probe failed', diff: JSON.stringify({ status: probe.status, runtime, expected, stderr: probe.stderr }) };
    ctx.recorder.event('tc-mail-475581.runtime', { runtime, note: 'Bun 1.5.0 retains the original fetch property; the requested undefined claim is false on the pinned runtime.' });

    const now = new Date('2026-12-24T00:00:00.000Z');
    const path = join(ctx.universeRoot, 'mail.sqlite');
    const initial = new MsgStore(path); initial.close();
    const db = new Database(path);
    db.query("INSERT OR REPLACE INTO sqlite_sequence(name, seq) VALUES ('msg_messages', 475580)").run();
    db.close();
    const body = '[HAND-104 mail#475581] 추가 재현 #475577: 원본 83d989의 test/forbid-external-effects.ts를 bunx tsgo --ignoreConfig --noEmit --skipLibCheck --target esnext --module preserve --moduleResolution bundler --types bun 로 단독 검사 시 TS2741 두 건 재현, 현재 수정본 exit 0. 단 Bun spyOn.mockImplementation은 함수 속성을 복사하지 않아 fetch.preconnect / execFile.__promisify__ 런타임 undefined(TypeError); 속성 구현이 사용된다는 주장은 금물. proof 파일은 계속 부재, PR 미생성.';
    const store = new MsgStore(path, { now: () => now });
    const sent = store.post({ from: 'HAND-104', to: 'TC', kind: 'request', body }); store.close();
    const tc = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!tc || sent.id !== 475581) return { ok: false, reason: 'Synthetic message setup failed', diff: JSON.stringify({ id: sent.id, tc: !!tc }) };
    const filed: Array<{ cell: string; owner: string; mail: number | string; body: string }> = [];
    const port = { ...liveOrganMail(path), fileGoal: (cell: string, _title: string, owner: string, mail: number | string, text: string) => {
      filed.push({ cell, owner, mail, body: text }); return cell;
    } };
    const first = intakeOrganMail(tc, 'tc-super-agent', ctx.universeRoot, now, port);
    const replay = intakeOrganMail(tc, 'tc-super-agent', ctx.universeRoot, now, port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, 'tc'));
    const observed = { first, replay, filed, rows };
    ctx.recorder.event('tc-mail-475581.intake', observed);
    if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || replay.read !== 0 || filed.length !== 1 || filed[0]?.cell !== 'TC-MAIL-475581' || filed[0]?.owner !== 'TC' || filed[0]?.mail !== 475581 || filed[0]?.body !== body || !rows.some(r => r.id === 'tc:mail#475581' && r.status === 'verified')) {
      return { ok: false, reason: 'Request was not filed exactly once with its original boundaries', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];
