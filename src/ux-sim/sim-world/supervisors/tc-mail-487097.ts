import { join } from 'node:path';
import { appendFileSync, mkdirSync } from 'node:fs';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { intakeOrganMail, liveOrganMail } from '../../../kit/elan-organ/coordinator-mail.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { Database } from 'bun:sqlite';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-487097', title: 'Inventory repair changes to landing and verifies health',
  async run(ctx) {
    const root = ctx.universeRoot, now = Date.parse('2026-12-23T12:00:00Z'), head = 'a'.repeat(40);
    const wakes: { graph: string; reason: string }[] = [];
    const mailBody = 'Change repair strategy for watch:PR inventory below target:open-prs; RECOVERY did not restore the signal. {"open_prs":1042,"open_prs_decrease_per_h":null,"idle_2h_prs":665,"new_untriaged_prs":905,"placed_per_30m":10,"outcome_fail_ratio_1h":0,"done_1h":24,"failed_1h":0,"canary_pass_ratio":0,"stale_owned_cells":932,"loop_windows_folded_30m":207,"canary_decided_open":1}';
    mkdirSync(join(root, 'msg'), { recursive: true });
    const mailPath = join(root, 'msg/messages.db');
    const store = new MsgStore(mailPath, { now: () => new Date(now), addressBook: null, batonDir: null, incidentStateRoot: null });
    store.close();
    const db = new Database(mailPath);
    db.query("INSERT INTO sqlite_sequence(name,seq) VALUES ('msg_messages',487096)").run();
    db.close();
    const post = new MsgStore(mailPath, { now: () => new Date(now), addressBook: null, batonDir: null, incidentStateRoot: null });
    const message = post.post({ from: 'FED-AUDITOR', to: 'TC', kind: 'request', intent: 'request', body: mailBody }, { dedupe: false });
    post.close();
    const spec = loadOrgans().find(o => o.name === 'tc')?.spec;
    if (!spec) return simWorldFailure('TC organ missing');
    const filed: { cell: string; body: string; claim: string; mail: number | string }[] = [];
    const mailPort = { ...liveOrganMail(mailPath), fileGoal: (cell: string, _title: string, _owner: string, mail: number | string, body: string, claim: string) => {
      filed.push({ cell, body, claim, mail }); return cell;
    } };
    const intake = intakeOrganMail(spec, 'tc-super-agent', root, new Date(now), mailPort);
    const again = intakeOrganMail(spec, 'tc-super-agent', root, new Date(now + 60000), mailPort);
    const mailOK = message.id === 487097 && intake.read === 1 && again.read === 0 && filed.length === 1 &&
      filed[0]?.cell === 'TC-MAIL-487097' && filed[0]?.mail === 487097 && filed[0]?.body === mailBody && filed[0]?.claim.includes(mailBody) === true;
    const goals: Record<string, unknown> = {};
    for (let i = 0; i < 932; i++) goals[`stale-${i}`] = { id: `stale-${i}`, status: 'verified', at: new Date(now - 3 * 3600000).toISOString() };
    for (let i = 0; i < 24; i++) goals[`done-${i}`] = { id: `done-${i}`, status: 'done', at: new Date(now - 60000).toISOString() };
    writeJsonAtomic(join(root, 'loop-agents/fleet-conductor/ledger.json'), { goals, batches: { b: { at: new Date(now - 60000).toISOString(), state: 'running', goals: Array.from({ length: 10 }, (_, i) => `placed-${i}`) } }, pregates: {} });
    const registry = openTriggerRegistry(root);
    const insert = registry.query("INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, error, updated_at) VALUES ('folded', ?, 'live', 'stale-skipped', 1, 'coalesced: cap-deferred', ?)");
    for (let i = 0; i < 207; i++) { const at = new Date(now - i * 1000).toISOString(); insert.run(at, at); }
    registry.close();
    const prs = Array.from({ length: 1042 }, (_, i) => ({ number: i + 1, headRefOid: head, updatedAt: new Date(now - (i < 665 ? 3 : 1) * 3600000).toISOString() }));
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    for (let i = 905; i < 1042; i++) appendFileSync(join(root, 'land-graph/pr-triage.jsonl'), JSON.stringify({ at: new Date(now).toISOString(), pr: i + 1, head, state: 'readied' }) + '\n');
    writeJsonAtomic(join(root, 'loop-agents/fleet-lead/last-tick.json'), { at: now, canary_pass_ratio: 0, canary_decided_open: true });
    const tick = (at: number, count: number, items: typeof prs | undefined) => {
      writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: new Date(at).toISOString() });
      return catchTick(root, at, { decisions: [], hosts: () => ['minih', 'aws2'], snapshot: { at, count, prs: items },
        git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }), door: () => ({ rc: 0, out: '' }),
        surgery: { wake: (graph, reason) => { wakes.push({ graph, reason }); return true; }, value: () => 'not asked', repair: cell => cell.id } });
    };
    const first = tick(now, 1042, prs);
    const state = () => readJson<{ episodes: Record<string, { line: string; status: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
    const episode = () => Object.values(state()?.episodes ?? {}).find(e => e.line === 'PR inventory below target');
    const n = first.result.numbers;
    const initial = first.result.active.includes('PR inventory below target:open-prs') && episode()?.status === 'open' &&
      n.open_prs === 1042 && n.open_prs_decrease_per_h === null && n.idle_2h_prs === 665 && n.new_untriaged_prs === 905 && n.canary_pass_ratio === 0 && n.canary_decided_open === 1 && n.placed_per_30m === 10 && n.outcome_fail_ratio_1h === 0 &&
      n.done_1h === 24 && n.failed_1h === 0 && n.stale_owned_cells === 932 && n.loop_windows_folded_30m === 207;
    const inventoryWakes = wakes.filter(w => w.reason.includes('WATCH frees «PR inventory below target»'));
    const strategy = inventoryWakes.length === 1 && inventoryWakes[0]?.graph === 'land-graph';
    tick(now + 6 * 60000, 1042, undefined);
    const unknown = episode()?.status !== 'closed';
    tick(now + 12 * 60000, 0, []);
    const healthy = episode()?.status === 'closed';
    const result = { mailOK, initial, strategy, unknown, healthy, numbers: n, wakes };
    ctx.recorder.event('inventory-repair', result);
    if (!mailOK || !initial || !strategy || !unknown || !healthy) return simWorldFailure(JSON.stringify(result));
    return { ok: true };
  },
}];
