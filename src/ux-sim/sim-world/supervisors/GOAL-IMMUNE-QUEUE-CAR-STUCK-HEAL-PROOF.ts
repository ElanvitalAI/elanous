import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { runQueueImmunePatrol } from '../../../kit/immune/queue-patrol.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { fileQueueStore, parseQueue } from '../../../land-graph/train/queue.js';
import { tryAdvisoryFileLock } from '../../../storage/advisory-file-lock.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const base = 'GOAL-IMMUNE-QUEUE-CAR-STUCK-HEAL-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = ['happy', 'stale-head', 'concurrent-writer'].map(edge => ({
  id: edge === 'happy' ? base : `${base}-${edge.toUpperCase()}`,
  title: `Stuck queue car recovery: ${edge}`,
  engines: ['graph'],
  async run({ universeRoot: stateRoot, recorder, seed }) {
    const policyDir = join(stateRoot, 'policies');
    mkdirSync(policyDir, { recursive: true });
    const source = policiesDir();
    for (const name of ['immune.yaml', 'land-train.yaml']) writeFileSync(join(policyDir, name), readFileSync(join(source, name)));
    // Use the shipped policy (including its activation flag): disabling the fix makes every scene fail.
    const immune = parse(readFileSync(join(policyDir, 'immune.yaml'), 'utf8'));
    const train = parse(readFileSync(join(policyDir, 'land-train.yaml'), 'utf8'));
    train.intake.window = 2;
    writeFileSync(join(policyDir, 'land-train.yaml'), stringify(train));
    const wait = immune.queue_patrol.stuck_wait_min * 60_000;
    const queueFile = join(stateRoot, 'lane.queue'), trainLedger = join(stateRoot, 'train.jsonl');
    const pr = 18000 + seed * 10, other = pr + 1, blocker = pr + 2;
    let line = `${pr}|head=old receipt=verified stack-parent=7`;
    const start = Date.parse('2026-12-22T00:00:00Z');
    writeFileSync(queueFile, `${other}|first\n${blocker}|second\n${line}\n`);
    writeFileSync(trainLedger, '');
    // Two more cars get in line at the very moment the patrol frees the lock: the promoted car is outside the window again before anybody reads the file.
    let late = '';
    const queueStore = (file: string) => ({ transact: (update: (before: string) => string | undefined) => {
      const store = fileQueueStore(file), done = store.transact(update);
      if (late && readFileSync(file, 'utf8').startsWith(line)) store.transact(before => `${late}${before}`);
      return done;
    } });
    const patrol = (at: number) => runQueueImmunePatrol({ stateRoot, queueFile, trainLedger, policyDir, now: new Date(at), by: 'fixture', queueStore });
    if (patrol(start).recovered.length) return simWorldFailure('Fresh observation was treated');
    if (patrol(start + wait - 1).recovered.length) return simWorldFailure('Wait threshold was ignored');
    let due = start + wait;
    if (edge === 'stale-head') {
      // The author replaces the head after observation. Old wait age must not authorize this different line.
      line = `${pr}|head=new receipt=new-proof stack-parent=7`;
      fileQueueStore(queueFile).transact(before => before.replace('head=old receipt=verified', 'head=new receipt=new-proof'));
      if (patrol(due).recovered.length || parseQueue(readFileSync(queueFile, 'utf8'))[0]?.pr === pr) return simWorldFailure('Stale head authorized a promotion');
      due += wait;
    }
    if (edge === 'concurrent-writer') {
      const release = tryAdvisoryFileLock(`${queueFile}.lk`);
      if (!release) return simWorldFailure('Fixture could not acquire queue lock');
      try {
        if (patrol(due).recovered.length) return simWorldFailure('Concurrent writer lock was bypassed');
      } finally { release(); }
      // Another writer adds a car before retry. No queue row may be lost during promotion.
      fileQueueStore(queueFile).transact(before => `${pr + 3}|concurrent\n${before}`);
      late = `${pr + 4}|late\n${pr + 5}|late\n`;
    }
    const result = patrol(due + 1);
    const now = readFileSync(queueFile, 'utf8');
    if (!now.startsWith(late)) return simWorldFailure('The late cars did not get in line');
    const text = now.slice(late.length);
    const receipt = readCases(stateRoot, 'immune-queue-stuck').find(c => c.meta.promoted === true);
    if (result.recovered.length !== 1 || result.recovered[0] !== pr || !text.startsWith(`${line}\n`) ||
        parseQueue(text).length !== (edge === 'concurrent-writer' ? 4 : 3) || receipt?.state !== 'resolved') {
      return simWorldFailure(`Expected one verified promotion preserving all lines: ${JSON.stringify(result)}`);
    }
    // A train observation suppresses treatment for an unrelated queued car, even after its wait elapsed.
    writeFileSync(trainLedger, JSON.stringify({ event: 'train.take', at: new Date(due + 1).toISOString(), cars: [blocker, other, pr + 3, pr + 4, pr + 5] }) + '\n');
    if (patrol(due + 2).recovered.length) return simWorldFailure('Treatment repeated despite train activity');
    recorder.event('immune.queue-car-stuck', { edge, pr, treatment: receipt.meta.treatment, verified: true });
    return { ok: true };
  },
}));
