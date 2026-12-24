// FU-RECOVERY-B57D5757392989BC79BB-344 — Steward-mail and organ tick staleness detection and recovery
// Already fixed on main:
// - FU-RECOVERY-B57D5757392989BC79BB-19 (#49225): resume overdue steward-mail fires after restart
// - FAIL-STRUCT-67CD20316B0A2508C7EA-717 (#50696): respect goal_deadline_min in organ staleness period (stage-meter 30m)
// - SHORT-RUNS-OWN-LANE (#52493) / load brake (#52174) / AUDIT-ACTS-ONE-PROCESS (#52469): prevent organ starvation & write audit rows
// This scene drives catchTick + watchHeal + meterOnce against the reported 2026-12-21T23:48:33.524Z evidence across all three organs.
import { readFileSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { catchTick } from '../../../kit/director-catch/live.js';
import { observe } from '../../../kit/bottleneck-doctor/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { meterOnce } from '../../../kit/stage-meter/node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LAST_TICK_ISO = '2026-12-21T23:48:33.524Z';
const LAST_TICK_MS = Date.parse(LAST_TICK_ISO);
const MINUTE = 60_000;
const HEAD = 'a'.repeat(40);

const STEWARD_REF = 'loop-agents/steward-mail/last-tick.json';
const STAGE_METER_REF = 'stage-meter/last-tick.json';
const AUDIT_REF = 'elan/organs/op/landing-audit.jsonl';

const OTHER_ORGANS = [
  'elan/organs/op/ceo-ticks.jsonl',
  'elan/organs/pipeline-council/ticks.jsonl',
  'elan/organs/capacity-council/ticks.jsonl',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-B57D5757392989BC79BB-344',
    title: 'Steward-mail and organ tick staleness detection and recovery',
    async run(ctx) {
      const root = ctx.universeRoot;
      // The watcher deliberately ignores declarations that were never registered on this root.
      const repo = resolve(import.meta.dir, '../../../..');
      const db = openTriggerRegistry(root);
      try {
        for (const id of ['stage-meter', 'op-landing-auditor'])
          registerTrigger(db, readTriggerDecl(`graphs/triggers/${id}.yaml`, repo), { now: new Date(LAST_TICK_MS), packageRoot: repo });
      } finally { db.close(); }

      const touch = (rel: string, data: object, atMs: number) => {
        const at = new Date(atMs);
        writeJsonAtomic(join(root, rel), data);
        utimesSync(join(root, rel), at, at);
      };

      const runCatch = (atMs: number) => {
        const iso = new Date(atMs).toISOString();
        touch('land-rail/main-status.json', { head: HEAD, status: 'green', checkedAt: iso }, atMs);
        touch('loop-agents/heal/last-tick.json', { at: iso }, atMs);
        for (const rel of OTHER_ORGANS) touch(rel, { at: iso }, atMs);
        return catchTick(root, atMs, {
          decisions: [],
          snapshot: { at: atMs, count: 0 },
          hosts: () => ['left', 'right'],
          git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? HEAD : '25' }),
          door: () => ({ rc: 0, out: '' }),
        });
      };

      // Seed the three reported organs at LAST_TICK_ISO.
      touch(STEWARD_REF, { at: LAST_TICK_ISO }, LAST_TICK_MS);
      touch(STAGE_METER_REF, { at: LAST_TICK_ISO, metrics: 1 }, LAST_TICK_MS);
      touch(AUDIT_REF, { at: LAST_TICK_ISO }, LAST_TICK_MS);

      // 1. At +23m: within steward-mail (24m), stage-meter (30m), and op-landing-auditor (120m) windows.
      const r23 = runCatch(LAST_TICK_MS + 23 * MINUTE);
      ctx.recorder.event('check-23m', { active: r23.result.active });
      for (const ref of [STEWARD_REF, STAGE_METER_REF, AUDIT_REF]) {
        if (r23.result.active.includes(`Organ tick stale:${ref}`)) {
          return simWorldFailure(JSON.stringify(r23.result.active), `${ref} fired Organ tick stale at 23m`);
        }
      }

      // 2. At +25m: steward-mail (>24m) fires with exact historical evidence and opens a GUARDIAN restart-tick prescription.
      const r25 = runCatch(LAST_TICK_MS + 25 * MINUTE);
      ctx.recorder.event('check-25m', { active: r25.result.active });
      if (!r25.result.active.includes(`Organ tick stale:${STEWARD_REF}`)) {
        return simWorldFailure(JSON.stringify(r25.result.active), 'Expected steward-mail Organ tick stale at 25m');
      }
      if (r25.result.active.includes(`Organ tick stale:${STAGE_METER_REF}`) || r25.result.active.includes(`Organ tick stale:${AUDIT_REF}`)) {
        return simWorldFailure(JSON.stringify(r25.result.active), 'stage-meter or op-landing-auditor fired early at 25m');
      }
      const heal25 = readJson<{ episodes: Record<string, { status?: string; owner?: string; evidence?: string }> }>(
        join(root, 'loop-agents/fed-auditor/catch/heal.json'),
      );
      const stewardEp = heal25?.episodes[`Organ tick stale:${STEWARD_REF}`];
      if (!stewardEp || stewardEp.status !== 'open' || stewardEp.owner !== 'GUARDIAN' || stewardEp.evidence !== `last=${LAST_TICK_ISO}`) {
        return simWorldFailure(JSON.stringify(stewardEp), 'Expected open GUARDIAN episode for steward-mail with historical evidence');
      }
      const rxRows25 = readFileSync(join(root, 'coord-homeostasis/prescriptions.jsonl'), 'utf8')
        .trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { agent?: string; action?: string; state?: string });
      if (!rxRows25.some(r => r.agent === 'steward-mail' && r.action === 'restart-tick' && r.state === 'open')) {
        return simWorldFailure(JSON.stringify(rxRows25), 'Expected open restart-tick prescription for steward-mail');
      }

      // 3. steward-mail ticks at +26m; at +31m steward-mail closes as verified, stage-meter (>30m) fires, op-landing-auditor stays silent.
      const stewardRecoverMs = LAST_TICK_MS + 26 * MINUTE;
      touch(STEWARD_REF, { at: new Date(stewardRecoverMs).toISOString() }, stewardRecoverMs);
      const r31 = runCatch(LAST_TICK_MS + 31 * MINUTE);
      ctx.recorder.event('check-31m', { active: r31.result.active });
      if (r31.result.active.includes(`Organ tick stale:${STEWARD_REF}`)) {
        return simWorldFailure(JSON.stringify(r31.result.active), 'steward-mail did not clear after tick recovery');
      }
      const heal31 = readJson<{ episodes: Record<string, { status?: string }> }>(
        join(root, 'loop-agents/fed-auditor/catch/heal.json'),
      );
      if (heal31?.episodes[`Organ tick stale:${STEWARD_REF}`]?.status !== 'closed') {
        return simWorldFailure(JSON.stringify(heal31?.episodes[`Organ tick stale:${STEWARD_REF}`]), 'Expected steward-mail episode to close after recovery');
      }
      const rxRows31 = readFileSync(join(root, 'coord-homeostasis/prescriptions.jsonl'), 'utf8')
        .trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { agent?: string; state?: string });
      if (!rxRows31.some(r => r.agent === 'steward-mail' && r.state === 'verified')) {
        return simWorldFailure(JSON.stringify(rxRows31), 'Expected verified prescription row for steward-mail after recovery');
      }
      if (!r31.result.active.includes(`Organ tick stale:${STAGE_METER_REF}`)) {
        return simWorldFailure(JSON.stringify(r31.result.active), 'Expected stage-meter Organ tick stale at 31m');
      }
      if (r31.result.active.includes(`Organ tick stale:${AUDIT_REF}`)) {
        return simWorldFailure(JSON.stringify(r31.result.active), 'op-landing-auditor fired early at 31m');
      }

      // 4. stage-meter recovers via meterOnce at +110m (within 30m of +121m); at +121m stage-meter is clear and op-landing-auditor (>120m) fires.
      const meterRecoverMs = LAST_TICK_MS + 110 * MINUTE;
      await meterOnce(root, meterRecoverMs, {
        observe: (r, at, config, io) => observe(r, at, config, {
          ...io,
          idle: async () => null,
          jobKindZeroSuccess: async () => [],
          gitLog: () => ({ status: 1, stdout: '' }),
          output: { pulls: () => { throw new Error('unavailable'); }, git: () => null },
          env: { NODE_ENV: 'test' },
        }),
      });
      const meterTick = readJson<{ at?: string }>(join(root, STAGE_METER_REF));
      if (meterTick?.at !== new Date(meterRecoverMs).toISOString()) {
        return simWorldFailure(JSON.stringify(meterTick), 'stage-meter did not write its recovery tick');
      }
      utimesSync(join(root, STAGE_METER_REF), new Date(meterRecoverMs), new Date(meterRecoverMs));
      const stewardKeepAliveMs = LAST_TICK_MS + 115 * MINUTE;
      touch(STEWARD_REF, { at: new Date(stewardKeepAliveMs).toISOString() }, stewardKeepAliveMs);

      const r121 = runCatch(LAST_TICK_MS + 121 * MINUTE);
      ctx.recorder.event('check-121m', { active: r121.result.active });
      if (r121.result.active.includes(`Organ tick stale:${STAGE_METER_REF}`)) {
        return simWorldFailure(JSON.stringify(r121.result.active), 'stage-meter did not clear after meterOnce recovery');
      }
      if (!r121.result.active.includes(`Organ tick stale:${AUDIT_REF}`)) {
        return simWorldFailure(JSON.stringify(r121.result.active), 'Expected op-landing-auditor Organ tick stale at 121m');
      }

      // 5. op-landing-auditor writes a fresh row at +122m; at +128m all three organs are clear.
      const auditRecoverMs = LAST_TICK_MS + 122 * MINUTE;
      touch(AUDIT_REF, { at: new Date(auditRecoverMs).toISOString() }, auditRecoverMs);
      const r128 = runCatch(LAST_TICK_MS + 128 * MINUTE);
      ctx.recorder.event('check-128m', { active: r128.result.active });
      for (const ref of [STEWARD_REF, STAGE_METER_REF, AUDIT_REF]) {
        if (r128.result.active.includes(`Organ tick stale:${ref}`)) {
          return simWorldFailure(JSON.stringify(r128.result.active), `${ref} did not clear after organ tick recovery`);
        }
      }

      ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5 });
      return { ok: true };
    },
  },
];
