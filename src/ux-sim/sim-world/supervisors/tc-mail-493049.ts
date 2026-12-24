import { Database } from 'bun:sqlite';
import { join, resolve } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { intakeOrganMail, liveOrganMail } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const body = '[판정 집사 · 필수 반송] WEAVE-PLAY-AB-CORE: 필수 1 반송: Complete core — missing C1 test src/graph-v2/play/play.test.ts. 서명하지 않음 — 채우면 다음 틱에 다시 판정.';
const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-493049', title: 'Play A/B C1 test and review mail intake',
  async run(ctx) {
    const test = Bun.spawnSync([process.execPath, 'test', 'src/graph-v2/play/play.test.ts', '-t', 'Play A/B compares same seeds and emits deterministic decisions'], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe', timeout: 120000 });
    const output = new TextDecoder().decode(test.stderr);
    if (test.exitCode !== 0 || !output.includes('(pass) Play A/B compares same seeds and emits deterministic decisions') || !output.includes('1 pass'))
      return simWorldFailure('C1: Play A/B test did not pass', output);
    const path = join(ctx.universeRoot, 'mail.sqlite');
    const initial = new MsgStore(path); initial.close();
    const db = new Database(path);
    db.query("INSERT OR REPLACE INTO sqlite_sequence(name, seq) VALUES ('msg_messages', 493048)").run(); db.close();
    const store = new MsgStore(path);
    const sent = store.post({ from: 'REVIEW-LOOP', to: 'TC', kind: 'request', body }); store.close();
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec || sent.id !== 493049) return simWorldFailure('U1: synthetic mail not created');
    const filed: Array<{ cell: string; owner: string; id: number | string; body: string; claim: string }> = [];
    const port = { ...liveOrganMail(path), fileGoal: (cell: string, _title: string, owner: string, id: number | string, text: string, claim: string) => { filed.push({ cell, owner, id, body: text, claim }); return cell; } };
    const now = new Date('2026-12-24T00:00:00Z');
    const first = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const repeat = intakeOrganMail(spec, 'tc-super-agent', ctx.universeRoot, now, port);
    const goal = filed[0];
    if (first.read !== 1 || first.routed?.['fleet-goal'] !== 1 || repeat.read !== 0 || filed.length !== 1 || goal?.cell !== 'TC-MAIL-493049' || goal.owner !== 'TC' || goal.id !== 493049 || goal.body !== body || !goal.claim.includes('missing C1 test src/graph-v2/play/play.test.ts'))
      return simWorldFailure('E1/U1: mail boundary or routing failed', JSON.stringify({ first, repeat, filed }));
    ctx.recorder.event('tc-mail-493049', { test: 'passed', first, repeat, filed });
    return { ok: true };
  },
}];
