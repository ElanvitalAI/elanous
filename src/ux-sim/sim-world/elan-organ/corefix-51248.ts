import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { readAudits, runAudit, type ActRunner } from '../../../kit/landing-audit/live.js';
import { loadAuditPolicy } from '../../../kit/landing-audit/index.js';
import { appendRepairRow } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenario } from '../types.js';

const H = 3_600_000, T = Date.parse('2026-12-09T00:30:00Z');
const head = (pr: number) => pr.toString(16).padStart(40, '0');
const isRepair = (argv: readonly string[]) => argv.slice(0, 3).join(' ') === 'land repair one';
function world(root: string, run: ActRunner, overrides: { acts_per_class_max?: number; window_min?: number } = {}) {
  const { policy } = loadIncidentPolicy();
  const incidents: IncidentIo = { stateRoot: root, policy: policy!, notify: () => {} };
  const audit = (h: number, prs: number[]) => {
    const now = T + h * H;
    for (const agent of ['run-doctor', 'gate-desk']) { const f = join(root, 'loop-agents', agent, 'last-tick.json'); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, '{}'); utimesSync(f, new Date(now), new Date(now)); }
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const entries: [number, string, string][] = [...Array.from({ length: overrides.acts_per_class_max ? 50 : 3 }, (_, i) => [901 + i, 'stale-head', 'stale'] as [number, string, string]), ...prs.map(pr => [pr, 'merge-conflict', 'needs-merge'] as [number, string, string])];
    writeFileSync(join(root, 'land-graph/ledger.jsonl'), entries.flatMap(([pr, cls, why]) => ['refused', 'decision'].map(event => JSON.stringify({ at: new Date(now - 300_000).toISOString(), mode: 'live', event, action: 'refuse', cls, why, pr, head: head(pr) }))).join('\n') + '\n');
    runAudit({ stateRoot: root, nowMs: now, branchOf: () => 'OP/fix', incidents, run, policy: { ...loadAuditPolicy(), ...overrides } });
    return readAudits(root).at(-1)!;
  };
  return { audit, open: () => readIncidents(incidents).filter(i => i.state !== 'resolved').map(i => i.key) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51248', title: 'Landing audit retains and probes failed doors until real recovery',
  async run(ctx) {
    const errors: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => { for (const row of ['C1', 'E1', 'U1']) if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${row}-${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
    const success: ActRunner = argv => ({ rc: 0, out: isRepair(argv) ? 'first in the repair lane' : 'posted' });
    const root = join(ctx.universeRoot, 'late'); const late = world(root, success);
    const requested = late.audit(0, [201]); late.audit(1, [201]); late.audit(2, [201]);
    check('shipped-wake', true, existsSync(join(root, 'land-graph/repair-wake.json')) && requested.acts.some(a => a.act === 'repair-one' && a.rc === 0 && a.out?.startsWith('repair-wake.json')));
    check('one-silent-incident', 1, late.open().filter(k => k === 'landing-audit-door:repair-one:no-answer').length);
    appendRepairRow(root, { at: new Date(T + 28 * H).toISOString(), pr: 201, head: head(201), result: 'repaired', why: 'merged main' });
    const answered = late.audit(29, [201]);
    check('fault1-late-answer', true, (answered.results ?? []).some(r => r.result === 'repaired' && r.asked_at === new Date(T).toISOString()));
    check('fault1-incident', false, late.open().includes('landing-audit-door:repair-one:no-answer'));

    const vanished = world(join(ctx.universeRoot, 'vanished'), success);
    vanished.audit(0, [202]); vanished.audit(1, [202]); vanished.audit(2, [202]);
    check('fault2-started', true, vanished.open().includes('landing-audit-door:repair-one:no-answer'));
    vanished.audit(29, []);
    check('fault2-incident', true, vanished.open().includes('landing-audit-door:repair-one:no-answer'));
    let saturated = true;
    const delivered = world(join(ctx.universeRoot, 'delivered'), () => ({ rc: 0, out: saturated ? 'receiver saturated · digest only' : 'posted' }));
    delivered.audit(0, [203]); delivered.audit(1, [203]);
    check('fault2-message-incident', true, delivered.open().some(k => k.startsWith('landing-audit-door:author-notice:')));
    saturated = false; const recovered = delivered.audit(7, [203]);
    check('fault2-real-delivery', 'posted', recovered.acts.find(a => a.act === 'author-notice')?.out);
    check('fault2-delivery-closes', false, delivered.open().some(k => k.startsWith('landing-audit-door:author-notice:')));

    const probe = world(join(ctx.universeRoot, 'probe'), success, { window_min: 180 });
    probe.audit(0, [301, 302]); probe.audit(2, [301, 302]); probe.audit(4, [301, 302]);
    const p8 = probe.audit(10, [301, 302]); const p9 = probe.audit(11, [301, 302]);
    const sent = (a: typeof p8) => a.acts.filter(x => x.act === 'repair-one' && x.rc === 0).length;
    check('fault3-first-probe', 1, sent(p8)); check('fault3-next-hour', 0, sent(p9));

    const scope = world(join(ctx.universeRoot, 'scope'), success);
    scope.audit(0, [501]); scope.audit(1, [501]); scope.audit(2, [501]);
    const during = scope.audit(3, [502]);
    check('scope-seen-during-probe-stopped', true, during.acts.some(a => a.act === 'repair-one' && a.pr === 502 && a.out?.startsWith('door-stopped')));
    scope.audit(8, [501]);
    const after = scope.audit(14, [503, 504]);
    check('scope-new-after-probe-asked', [503, 504], after.acts.filter(a => a.act === 'repair-one' && a.rc === 0).map(a => a.pr));
    const next = scope.audit(15, [502, 505, 506]);
    check('scope-seen-still-stopped', true, next.acts.some(a => a.act === 'repair-one' && a.pr === 502 && a.out?.startsWith('door-stopped')));
    check('scope-later-asks-do-not-revive-global-stop', [505, 506], next.acts.filter(a => a.act === 'repair-one' && a.rc === 0).map(a => a.pr));
    check('scope-incident-retained', true, scope.open().includes('landing-audit-door:repair-one:no-answer'));

    const many = world(join(ctx.universeRoot, 'many'), argv => ({ rc: 0, out: argv.some(x => x.includes('#400')) ? 'posted' : 'receiver saturated · digest only' }), { acts_per_class_max: 50 });
    const prs = Array.from({ length: 42 }, (_, i) => 400 + i);
    const first = many.audit(0, prs); many.audit(1, prs); const third = many.audit(2, prs);
    check('fault4-delivered', 'posted', first.acts.find(x => x.act === 'author-notice' && x.pr === 400)?.out);
    check('fault4-all-failing-stopped', 41, third.acts.filter(x => x.act === 'author-notice' && x.out?.startsWith('door-stopped')).length);
    check('fault4-ordinary-success', true, third.doors?.some(d => d.act === 'author-notice' && !d.all) ?? false);
    return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
  },
}];
