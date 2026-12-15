import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

const id = 'OP-SEAT-WIP-MULTI-HAND';
const repo = resolve(import.meta.dir, '../../../..');
const version = '0.4.14';
const seat = 'OP';
const activePr = 'SIM-OPEN-PR';
const offArea = 'SIM-OFF-AREA';
const capacity = 6; // Independent expectation for graphs/policies/seat-wip-capacity.yaml.
const targets = Array.from({ length: capacity }, (_, i) => `SIM-PARALLEL-${i + 1}`);

if (import.meta.main) {
  const { setElanousConfigDir } = await import('../../../elanous-config-dir.js');
  setElanousConfigDir(process.argv[2]!);
  const { addItem, listChecklist, setWriterIf } = await import('../../../release-loop/checklist.js');
  const { effectiveInstanceRoot } = await import('../../../instance/resolve.js');
  const { DEFAULT_RECEIPTS_DIR, defaultReviewResultsDir, resolveGhTarget, liveGhTargetDeps } = await import('../../../steward/space/sources.js');
  const { snapshotPath } = await import('../../../kit/gh-governor/open-pr-snapshot.js');
  const mode = process.argv[3];
  if (mode === 'seed') {
    for (const cell of [activePr, ...targets]) addItem(version, { id: cell, title: cell, owner: seat, priority: 'P1', doneCriterion: 'Synthetic work completed' });
    addItem(version, { id: offArea, title: offArea, doneCriterion: 'Synthetic work completed' });
  } else if (mode === 'read') {
    console.log(JSON.stringify(listChecklist(version)));
  } else if (mode === 'race') {
    const guard = { sharedCapacity: capacity, knownActiveCells: [activePr], writerOnly: true };
    const result = setWriterIf(version, targets.at(-1)!, { expectedOwner: seat, expectedWriter: null, to: seat, actor: seat, reason: 'racing from a stale snapshot', wipGuard: guard });
    console.log(JSON.stringify(result));
  }
  if (mode === 'snapshot' || mode === 'unavailable') {
    const target = resolveGhTarget(undefined, liveGhTargetDeps());
    const path = snapshotPath(effectiveInstanceRoot(), { slug: target.args[1] ?? null, ...(target.cwd ? { cwd: target.cwd } : {}) });
    if (mode === 'unavailable') {
      unlinkSync(path);
    } else {
      mkdirSync(DEFAULT_RECEIPTS_DIR, { recursive: true });
      mkdirSync(defaultReviewResultsDir(), { recursive: true });
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ v: 1, slug: target.args[1] ?? null, fetchedAt: Date.now(), prs: [{
        number: 45451, headRefOid: 'a'.repeat(40), headRefName: 'sim/op-open-pr', title: activePr,
        body: `작성: ${seat}\n칸: ${activePr}`, isDraft: true, updatedAt: new Date().toISOString(),
      }] }));
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'OP work claim uses shared WIP capacity through the isolated CLI and transactional ledger',
  async run({ universeRoot, recorder }) {
    const config = join(universeRoot, 'state');
    const bin = join(universeRoot, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    // Ambient NODE_ENV is not this child's (pod-device pattern) — same keys as before, typed as ProcessEnv.
    const env = Object.assign({} as NodeJS.ProcessEnv, { PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: universeRoot });
    const options = { cwd: repo, env, encoding: 'utf8' as const, timeout: 30_000 };
    const result = (r: ReturnType<typeof spawnElanousSync>) => {
      if (r.status === null) throw new Error(String(r.error ?? r.signal));
      return { code: r.status, line: r.stdout.toString().trim(), err: r.stderr.toString().trim() };
    };
    const fixture = (mode: string) => {
      const r = result(spawnSync(process.execPath, [import.meta.path, config, mode], options));
      equal(r.code, 0, JSON.stringify(r));
      return r.line;
    };
    const claim = (cell: string, by = seat) => {
      const r = result(spawnElanousSync(['--config-dir', config, 'work', 'claim', cell, '--seat', by, '--version', version, '--json'], {
        ...options, stateDir: config,
      }));
      recorder.event('work.claim', { cell, by, ...r });
      return r;
    };
    const refused = (cell: string, code: number, reason: RegExp, by = seat) => {
      const before = fixture('read');
      const r = claim(cell, by);
      equal(r.code, code, JSON.stringify(r));
      match(r.line, reason);
      deepStrictEqual(fixture('read'), before);
    };
    try {
      refused(targets[0]!, 5, /no cell/);
      fixture('seed');
      fixture('snapshot');
      refused(offArea, 3, /off-area/);
      for (const cell of targets.slice(0, -1)) {
        fixture('snapshot');
        const r = claim(cell);
        equal(r.code, 0, JSON.stringify(r));
        equal(JSON.parse(r.line).cell.id, cell);
      }
      fixture('snapshot');
      refused(targets.at(-1)!, 4, /WIP 6/);
      const beforeRace = fixture('read');
      // A stale request has no live pull snapshot; the writer CAS still counts durable claims plus its PR.
      const race = JSON.parse(fixture('race'));
      equal(race.outcome, 'lost');
      match(race.wipConflict, /SIM-/);
      deepStrictEqual(fixture('read'), beforeRace);
      refused('SIM-MISSING', 5, /no cell/);
      fixture('unavailable');
      refused(targets.at(-1)!, 3, /not claimable/);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'work claim boundary', diff: String(error) };
    }
  },
}];
