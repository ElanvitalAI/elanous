// ELAN-SIM-SCENE-SUP-AUDIT-FALSE-NORMAL — a sup-audit-kpi.yaml change runs the fleet-audit scenes in the policy-change gate:
//   · shipped policy → SUP-AUDIT-FALSE-NORMAL GREEN · the 12-12 TC unanswered-mail scene is GREEN
//   · regression (primary_breach.sick_after_min raised so «busy but red» buys «정상» again — the pre-#45351 verdict) → gate RED
//   · a broken policy (a required section gone) → error · exit 2, never a pass
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPolicyChangeGate } from '../policy-change-gate.js';
import { REPO_ROOT } from '../policy.js';
import { liveFleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { BodyEnv } from '../../../loop-agent/registry.js';

setDefaultTimeout(60_000); // 출처: one pure audit pass per scene — well under a second; headroom for a loaded host
const ACCT = 'graphs/policies/sup-audit-kpi.yaml';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function checkout(edit?: (text: string) => string): string {
  const root = mkdtempSync(join(tmpdir(), 'fleet-audit-gate-')); dirs.push(root);
  for (const p of ['graphs/policies', 'graphs/loop-agents', 'graphs/triggers/supervisor-auditor-agent.yaml', 'src/ux-sim/elan-sim/scenes/fleet-audit']) cpSync(join(REPO_ROOT, p), join(root, p), { recursive: true });
  if (edit) {
    const file = join(root, ACCT); const before = readFileSync(file, 'utf8'); const after = edit(before);
    if (after === before) throw new Error('the regression edit did not apply — the shipped policy changed shape; update this test');
    writeFileSync(file, after);
  }
  return root;
}
const verdicts = (g: Awaited<ReturnType<typeof runPolicyChangeGate>>) => g.results.map(r => [r.receipt?.scene, r.receipt?.verdict]);

test('shipped policy flags the unanswered-mail scene', async () => {
  const g = await runPolicyChangeGate([ACCT], checkout());
  expect(verdicts(g)).toEqual([['AUD-FALSE-GREEN-CONTROL-KPI', 'pass'], ['SUP-AUDIT-FALSE-NORMAL-UNANSWERED-MAIL', 'pass'], ['SUP-AUDIT-FALSE-NORMAL', 'pass']]);
  expect(g.exitCode).toBe(0);
  const unanswered = g.results.find(r => r.receipt?.scene === 'SUP-AUDIT-FALSE-NORMAL-UNANSWERED-MAIL')!.receipt!;
  expect(unanswered.expect[0]!.why).toMatch(/tc sick.*unanswered-mail,prescriptions-unconsumed.*미답 우편 58.*소비자 없는 처방 4/u);
  expect(unanswered.knownDefect).toBeNull();
});

test('regression: «busy but red» no longer sick (sick_after_min raised) → gate RED on brd-busy-red', async () => {
  const g = await runPolicyChangeGate([ACCT], checkout(t => t.replace(/^( {2}sick_after_min: )\d+/mu, '$1100000')));
  expect(g.exitCode).toBe(1);
  const main = g.results.find(r => r.receipt?.scene === 'SUP-AUDIT-FALSE-NORMAL')!.receipt!;
  expect(main.verdict).toBe('fail');
  expect(main.expect.filter(e => !e.pass).map(e => e.expect.row)).toEqual(['brd-busy-red']);
});

test('a broken policy is an error (exit 2), never a pass', async () => {
  const g = await runPolicyChangeGate([ACCT], checkout(t => t.replace(/^primary_breach:\n(?: .*\n)+/mu, '')));
  expect(g.exitCode).toBe(2);
  expect(g.results.every(r => r.receipt?.verdict === 'error')).toBe(true);
});

test('live facts preserve unreadable mail and exclude informational, answered and recent mail', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fleet-audit-facts-'));
  dirs.push(stateRoot);
  const now = new Date('2026-12-12T05:00:00Z');
  const env = { stateRoot, card: { id: 'fleet-audit', address: 'AUD', supervisor: 'OP' } } as BodyEnv;
  const member = { id: 'tc', l0: 'TC', trigger: null, cadenceMin: 15 };
  const policy = readAcctPolicy().policy!;
  const deps = liveFleetAuditDeps(env);
  const facts = () => deps.accountability!([member], now, policy, 60).get('tc');
  const msg = join(stateRoot, 'msg', 'messages.db');
  expect(facts()).toMatchObject({ unansweredMail: null, prescriptionsUnconsumed: null });
  const old = '2026-12-12T02:00:00Z';
  const recent = '2026-12-12T04:59:00Z';
  const store = new MsgStore(msg);
  try {
    const insert = store.db.query(`INSERT INTO msg_messages (id, sender, recipient, body, kind, intent, needs_ack, created_at, reply_to)
      VALUES (?, ?, ?, 'fixture', ?, ?, ?, ?, ?)`);
    insert.run(1, 'OP', 'TC', 'request', 'request', 1, old, null);
    insert.run(2, 'OP', 'TC', 'info', 'request', 1, old, null);
    insert.run(3, 'OP', 'TC', 'request', 'request', 1, old, null);
    insert.run(4, 'TC', 'OP', 'info', 'info', 0, recent, 3);
    insert.run(5, 'OP', 'TC', 'request', 'request', 1, recent, null);
    insert.run(6, 'OP', 'TC', 'request', 'request', 0, old, null);
    insert.run(7, 'OP', 'UX', 'info', 'info', 0, old, null);
  } finally { store.close(); }
  const rx = join(stateRoot, 'coord-homeostasis');
  mkdirSync(rx);
  writeFileSync(join(rx, 'prescriptions.jsonl'), [
    { finding: 'tc-open', agent: 'tc', state: 'open' },
    { finding: 'tc-consumed', agent: 'tc', state: 'open' },
    { finding: 'ux-open', agent: 'ux', state: 'open' },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  writeFileSync(join(rx, 'prescriptions-consumed.jsonl'), '{"finding":"tc-consumed"}\n');
  expect(facts()).toMatchObject({ unansweredMail: 1, prescriptionsUnconsumed: 1 });
  expect(deps.accountability!([{ ...member, id: 'ux' }], now, policy, 60).get('ux')).toMatchObject({ unansweredMail: 0 });
});
