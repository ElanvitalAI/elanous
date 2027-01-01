// Exercise the pinned assignment scene and the real work-next and work-who readers.
import { liveBusyOf } from '../../../kit/cell-busy/live.js';
import type { WorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import type { BoardCell } from '../../../steward/space/work-next.js';
import { simWorldScenarios as pinned } from './cell-pr-link-read-by-assign.js';
import { type SimWorldScenario } from '../types.js';
import { liveWorkWho } from '../../../kit/mail-route/block-answer-live.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveGhTargetDeps, resolveGhTarget } from '../../../steward/space/sources.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-PR-LINK-READ-BY-ASSIGN-REST-SHARED-LOOKUP',
  title: 'Assignment, work next and work who read shared PR evidence',
  async run(ctx) {
    for (const id of ['CELL-PR-LINK-READ-BY-ASSIGN', 'CELL-PR-LINK-AT-ASSIGN']) {
      const scenario = pinned.find(row => row.id === id);
      if (!scenario) return { ok: false, diff: `missing pinned scenario ${id}` };
      const result = await scenario.run(ctx);
      if (!result.ok) return result;
      ctx.recorder.event('pinned-assignment', { id, ok: true });
    }
    const cell = 'SIM-SHARED-LOOKUP';
    const now = Date.now();
    for (const [name, pr] of [
      ['branch', { number: 201, branch: 'OTHER/sim-shared-lookup', title: 'other', body: '' }],
      ['title', { number: 202, branch: 'OTHER/other', title: 'SIM-SHARED-LOOKUP — test', body: '' }],
      ['body', { number: 203, branch: 'OTHER/other', title: 'other', body: '칸: SIM-SHARED-LOOKUP' }],
    ] as const) {
      const source = { knownSeats: () => new Set(['OTHER', 'HAND-1']), openPrs: () => [{ ...pr, updatedAt: new Date(now).toISOString() }] } as unknown as WorkNextContext;
      const result = liveBusyOf('HAND-1', '0.4.27', now, source, ctx.universeRoot)?.({ id: cell } as BoardCell, 'HAND-1');
      ctx.recorder.event('work-next-pr', { name, result });
      if (typeof result !== 'string' || !result.includes(`#${pr.number}`)) return { ok: false, diff: `work next ${name}: expected #${pr.number}, observed ${String(result)}` };
    }
    const oldRoot = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    const oldConfig = getElanousConfigDirOverride(), oldConfigSource = getElanousConfigDirOverrideSource();
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    setElanousConfigDir(ctx.universeRoot, 'flag');
    try {
      const target = resolveGhTarget(undefined, liveGhTargetDeps());
      const slug = target.args[0] === '--repo' ? target.args[1]! : null;
      const snapshot = snapshotPath(ctx.universeRoot, { slug, ...(target.cwd ? { cwd: target.cwd } : {}) });
      const ledger = join(ctx.universeRoot, 'loop-agents/fleet-conductor/ledger.json');
      const land = join(ctx.universeRoot, 'land-graph/ledger.jsonl');
      for (const path of [snapshot, ledger, land]) mkdirSync(dirname(path), { recursive: true });
      writeFileSync(ledger, JSON.stringify({ goals: {} }));
      writeFileSync(land, '');
      const putPrs = (prs: unknown[]) => writeFileSync(snapshot, JSON.stringify({ v: 1, slug, fetchedAt: Date.now(), prs }));
      for (const [name, number, title, body, branch] of [
        ['branch', 201, 'other', '', 'OTHER/sim-shared-lookup'],
        ['title', 202, 'SIM-SHARED-LOOKUP — test', '', 'OTHER/other'],
        ['body', 203, 'other', '칸: SIM-SHARED-LOOKUP', 'OTHER/other'],
      ] as const) {
        putPrs([{ number, title, body, headRefName: branch, headRefOid: 'a'.repeat(40), updatedAt: new Date().toISOString(), files: [] }]);
        const who = liveWorkWho(cell, { version: '0.4.27', nowMs: Date.now() });
        ctx.recorder.event('work-who-pr', { name, evidence: who.ev });
        if (JSON.stringify(who.ev?.prs.map(pr => pr.number)) !== JSON.stringify([number])) return { ok: false, diff: `work who ${name}: expected [${number}], observed ${JSON.stringify(who.ev)}` };
      }
      putPrs([]);
      writeFileSync(ledger, JSON.stringify({ goals: { one: { id: cell, version: '0.4.27', status: 'placed', pr: 204 } } }));
      writeFileSync(land, JSON.stringify({ pr: 204, at: '2026-12-25T08:00:00.000Z', head: 'abcdef1234567890', event: 'landed' }) + '\n');
      const who = liveWorkWho(cell, { version: '0.4.27', nowMs: Date.now() });
      ctx.recorder.event('work-who-fleet-landed', { evidence: who.ev });
      if (JSON.stringify(who.ev?.landed) !== '[{"pr":204,"at":"2026-12-25T08:00:00.000Z","head":"abcdef1234567890"}]') return { ok: false, diff: `work who fleet landed: expected #204, observed ${JSON.stringify(who.ev)}` };
      return { ok: true };
    } finally {
      if (oldRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldRoot;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
      if (oldConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(oldConfig, oldConfigSource);
    }
  },
}];
