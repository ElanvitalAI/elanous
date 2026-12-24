import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { liveDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { readAudits, runAudit, verifyAudit } from '../../../kit/landing-audit/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494192', title: 'Merged pull requests do not break landing audit repair',
  async run({ universeRoot: root, recorder }) {
    const now = Date.parse('2026-12-23T12:00:00Z'), seat = join(root, 'seat-state');
    const prs = [53017, 51878, 51977], heads = ['7be8a337c0fd', 'f0706cbba265', 'cda71620709e'].map(h => h.padEnd(40, '0'));
    const policy = loadIncidentPolicy().policy!;
    const incidents: IncidentIo = { stateRoot: root, policy, notify: () => {} };
    const deps = liveDeps({ input: { vars: { stateRoot: root, seatState: seat } } });
    mkdirSync(deps.policy.ship.cwd.replace('{seatState}', seat), { recursive: true });
    const bin = join(root, 'bin'); mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\n[ "$1 $2" = "pr view" ] || exit 1\nprintf \'{"state":"MERGED","isDraft":false,"headRefOid":"0000000000000000000000000000000000000000"}\\n\'\n', { mode: 0o700 });
    const ledger = join(root, 'land-graph/ledger.jsonl'); mkdirSync(join(ledger, '..'), { recursive: true });
    const audit = (minute: number, old: boolean) => {
      const t = now + minute * 60_000;
      writeFileSync(ledger, prs.map((pr, i) => JSON.stringify({ at: new Date(t - 60_000).toISOString(), pr, head: heads[i], event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED' })).join('\n') + '\n');
      return runAudit({ stateRoot: root, nowMs: t, incidents, run: argv => {
        if (argv[0] !== 'autopilot') return { rc: 0, out: '' };
        if (old) return { rc: 2, out: `autopilot goal repair: PR #${argv[3]} is MERGED` };
        const r = spawnElanousSync(['--config-dir', root, ...argv], { stateDir: root, encoding: 'utf8', env: { NODE_ENV: 'test', PATH: `${bin}:${process.env.PATH}`, HOME: root, ELANOUS_SEAT_STATE: seat, ELANOUS_TRACK: 'OP' } });
        return { rc: r.status, out: `${r.stdout}${r.stderr}`.trim() };
      } });
    };
    audit(0, true); audit(1, true); audit(2, true);
    const open = readIncidents(incidents).filter(i => i.state !== 'resolved');
    if (open.length !== 1 || !open[0]!.key.includes('landing-audit-door:repair-goal:rc-2-autopilot-goal-repair-pr-is-merged')) return { ok: false, diff: 'incident did not open' };
    const result = audit(3, false);
    if ('reason' in result) return { ok: false, diff: `audit failed: ${result.reason}` };
    const acts = result.acts.filter(a => a.act === 'repair-goal');
    if (acts.length !== 3 || acts.some(a => a.rc !== 0 || !a.out?.includes('already-merged:'))) return { ok: false, diff: `merged repairs did not settle immediately: ${JSON.stringify(acts.map(a => [a.pr, a.rc, a.out]))}` };
    if (readIncidents(incidents).some(i => i.state !== 'resolved')) return { ok: false, diff: 'incident not resolved' };
    if (verifyAudit(root, now + 3 * 60_000, 60).outcome !== 'ok') return { ok: false, diff: 'supervisor verification failed' };
    audit(4, false);
    if (readAudits(root).at(-1)?.acts.some(a => a.act === 'repair-goal')) return { ok: false, diff: 'merged repairs repeated' };
    recorder.event('merged-settled', { prs: 3 });
    return { ok: true };
  },
}];
