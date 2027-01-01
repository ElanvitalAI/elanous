// TC-CAUSE-LANDING-PREGATE-REVIEW-1 — Restore the landing audit pregate review door
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadJobKinds, liveDeskStore, liveSubmitAsk } from '../../../kit/gate-desk/live.js';
import { loadIncidentPolicy, raise, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { readAudits, runAudit } from '../../../kit/landing-audit/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOUR = 3_600_000; // not-policy: unit conversion
const SIX_HOURS_MS = 216e5; // source: graphs/policies/coordinator-organs.yaml (6h landing audit window)
const T0 = Date.parse('2026-12-30T00:00:00Z');
const DOOR_KEY = 'landing-audit-door:pregate-head:review-must-open';
const HEAD_REVIEW_FAIL = '7f09b315663d'.padEnd(40, 'a');
const HEAD_CLEAN = '4bd84a62c5b7'.padEnd(40, 'b');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TC-CAUSE-LANDING-PREGATE-REVIEW-1',
    title: 'Restore the landing audit pregate review door',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'audit');
      const { policy } = loadIncidentPolicy();
      const incidents: IncidentIo = { stateRoot: root, policy: policy!, notify: () => {} };
      const land = join(root, 'land-graph');
      const reviews = join(root, 'review-results');
      mkdirSync(land, { recursive: true });
      mkdirSync(reviews, { recursive: true });
      writeFileSync(
        join(reviews, `synthetic-62553-${HEAD_REVIEW_FAIL.slice(0, 12)}.json`),
        JSON.stringify({
          pr: 62553,
          headCommit: HEAD_REVIEW_FAIL,
          reviewer: 'synthetic',
          reviewed: true,
          at: new Date(T0 - HOUR).toISOString(),
          verdict: 'fail',
          mustFix: ['open finding'],
          reviewRounds: { owner: 'OP' },
        }),
      );

      // Seed a legacy stopped pregate-head/review-must-open door & open incident (the state before the fix).
      const auditDir = join(root, 'elan', 'organs', 'op');
      mkdirSync(auditDir, { recursive: true });
      writeFileSync(
        join(auditDir, 'landing-audit.jsonl'),
        JSON.stringify({
          at: new Date(T0 - HOUR).toISOString(),
          window_min: 60,
          total: 1,
          top: [{ id: 'stale-receipt', count: 1, owner: 'GATE-DESK' }],
          first: 'stale-receipt',
          verify: null,
          acts: [{ class: 'stale-receipt', act: 'pregate-head', pr: 62553, head: HEAD_REVIEW_FAIL, host: null, owner: 'GATE-DESK', argv: [], rc: 1, out: 'review-must-open' }],
          doors: [{ act: 'pregate-head', cause: 'review-must-open', times: 7, tried_at: new Date(T0 - HOUR).toISOString(), all: false, prs: [`62553@${HEAD_REVIEW_FAIL.slice(0, 12)}`] }],
        }) + '\n',
      );
      raise(incidents, { key: DOOR_KEY, owner: 'TC', severity: 'P1', by: 'LANDING-AUDIT', actionRequired: true, detail: 'legacy stopped pregate-head review-must-open' }, new Date(T0 - HOUR));

      const store = liveDeskStore(root);
      const kinds = loadJobKinds();
      const param = (argv: readonly string[], name: string): string => {
        const prefix = `${name}=`;
        const idx = argv.findIndex(a => a === '--param' ? false : false);
        void idx;
        for (let i = 0; i < argv.length - 1; i++) {
          if (argv[i] === '--param' && argv[i + 1]!.startsWith(prefix)) return argv[i + 1]!.slice(prefix.length);
        }
        return '';
      };

      const runHour = (hours: number) => {
        const now = T0 + hours * HOUR;
        const tick = join(root, 'loop-agents', 'run-doctor', 'last-tick.json');
        mkdirSync(join(tick, '..'), { recursive: true });
        writeFileSync(tick, '{}');
        utimesSync(tick, new Date(now), new Date(now));
        const ledger = [
          { at: new Date(now - 10 * 60_000).toISOString(), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 62553, head: HEAD_REVIEW_FAIL, why: 'stale head' },
          { at: new Date(now - 5 * 60_000).toISOString(), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 59421, head: HEAD_CLEAN, why: 'stale head' },
        ];
        writeFileSync(join(land, 'ledger.jsonl'), ledger.map(r => JSON.stringify(r)).join('\n') + '\n');
        const res = runAudit({
          stateRoot: root,
          nowMs: now,
          incidents,
          branchOf: () => 'test',
          run: argv => {
            if (argv[0] !== 'job' || argv[1] !== 'submit') return { rc: 0, out: 'ok' };
            const by = argv[argv.indexOf('--by') + 1] ?? 'COS';
            const kind = argv[argv.indexOf('--kind') + 1] ?? 'pregate-light';
            const pr = param(argv, 'pr');
            const head = param(argv, 'head');
            try {
              const { submitted } = liveSubmitAsk(store, kinds, root, { kind, by, params: { pr, head } }, now, { find: () => null });
              return { rc: 0, out: `queued ${submitted?.job.key ?? ''}` };
            } catch (error) {
              return { rc: 1, out: error instanceof Error ? error.message : String(error) };
            }
          },
        });
        if ('reason' in res) throw new Error(`runAudit failed: ${res.reason}`);
        return res;
      };

      const audits = [0, 1, 2, 3, 4, 5].map(runHour);
      const endMs = T0 + 5 * HOUR;
      const recent = readAudits(root).filter(r => Date.parse(r.at) > endMs - SIX_HOURS_MS);
      if (recent.length < 5) {
        return simWorldFailure('audit-window-too-short', `expected >= 5 audits in 6h window, got ${recent.length}`);
      }
      const reviewDoorFailures = recent.flatMap(r => r.doors ?? []).filter(d => d.act === 'pregate-head' && d.cause === 'review-must-open');
      if (reviewDoorFailures.length !== 0) {
        return simWorldFailure(
          'pregate-head-review-must-open-door-failure',
          `expected 0 pregate-head/review-must-open doors in 6h window, got ${reviewDoorFailures.length}: ${JSON.stringify(reviewDoorFailures[0])}`,
        );
      }
      const stoppedActs = audits.flatMap(a => a.acts).filter(x => x.act === 'pregate-head' && (x.out ?? '').startsWith('door-stopped'));
      if (stoppedActs.length !== 0) {
        return simWorldFailure('pregate-head-door-stopped', `pregate-head was stopped: ${stoppedActs[0]?.out}`);
      }
      const cleanAdmitted = audits[0]!.acts.find(x => x.act === 'pregate-head' && x.pr === 59421);
      if (!cleanAdmitted || cleanAdmitted.rc !== 0) {
        return simWorldFailure('clean-pr-not-admitted', `expected PR 59421 pregate-head rc=0, got ${JSON.stringify(cleanAdmitted)}`);
      }
      const openIncident = readIncidents(incidents).find(i => i.key === DOOR_KEY && i.state !== 'resolved');
      if (openIncident) {
        return simWorldFailure('incident-still-open', `expected ${DOOR_KEY} to resolve, still ${openIncident.state}`);
      }
      ctx.recorder.event('pregate-review-door.restored', { audits: recent.length, cleanRc: cleanAdmitted.rc });
      return { ok: true };
    },
  },
];
