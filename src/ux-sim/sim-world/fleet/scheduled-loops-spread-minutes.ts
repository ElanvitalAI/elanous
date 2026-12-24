import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { listTriggers, openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { cronMatches } from '../../../domains/cron-match.js';
import { readTriggerDecl, shippedTriggerFiles } from '../../../loops/trigger-declaration.js';
import { classifyReserve, loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const expected: Record<string, [string, number]> = {
  'board-steward': ['2-59/10', 10], 'vm-roster': ['4-59/10', 10],
  'op-phase-calibrate': ['8-59/10', 10], 'risk-phase': ['2-59/10', 10],
  'hand-converge': ['4-59/10', 10], 'world-guide-refresh': ['8-59/10', 10],
  'supply-refill': ['2-59/10', 10], 'res-planner': ['2-59/30', 30], 'codex-mirror': ['14-59/30', 30],
};

const scheduleFixture: SimWorldScenario['run'] = async (ctx) => {
    const errors: string[] = [];
    // Exercise the same register --update entry used by the installation rail, in the test universe.
    const stateRoot = join(ctx.universeRoot, 'schedule-registry');
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root, stateRoot, reconcileTabs: async () => {} });
    const priorExit = process.exitCode;
    try {
      process.exitCode = 0;
      await program.parseAsync(['loop', 'trigger', 'register', '--update', '--json', ...Object.keys(expected).map(id => `graphs/triggers/${id}.yaml`)], { from: 'user' });
      if (Number(process.exitCode ?? 0) !== 0) errors.push('register --update failed');
    } finally { process.exitCode = priorExit; }
    const db = openTriggerRegistry(stateRoot, root);
    let registered: ReturnType<typeof listTriggers>;
    try { registered = listTriggers(db); } finally { db.close(); }
    for (const [id, [minute]] of Object.entries(expected)) {
      const cron = registered.find(row => row.graphId === id)?.cron;
      if (cron !== `${minute} * * * *`) errors.push(`registry ${id}: ${cron ?? 'missing'}`);
    }
    const rows = shippedTriggerFiles(root).flatMap(file => {
      try { return [readTriggerDecl(file, root)]; }
      catch (e) { if (file.startsWith('graphs/triggers/')) errors.push(`${file}: ${e}`); return []; }
    }).filter(d => d.cron);
    const policy = classifyReserve(loadRunTimeoutPolicy(), rows);
    const reserve = new Set(policy.reserve?.graphs ?? []);
    const stages = tickLoadPolicy().stages;
    const ordinary = rows.filter(d => d.lane !== 'reflex' && !reserve.has(d.graphId) && !stages.get(d.graphId)?.dedicated);
    const start = Date.parse('2026-12-23T18:00:00Z'); // 03:00 KST, an hour from the observation window
    function peak(includeBackup: boolean, before: boolean, hypotheticalBackup = false) {
      const candidates = rows.filter(d => ordinary.includes(d) || (includeBackup && d.graphId.startsWith('hq-backup-')));
      // Illustrative only: the brief does not identify three backups or their offsets.
      // Preserve periods and hours; never write these hypothetical values to declarations.
      const hypothetical: Record<string, string> = { 'hq-backup-chain-status': '2-59/15', 'hq-backup-chain-tail': '4-59/30', 'hq-backup-chain-full': '32' };
      return Math.max(...Array.from({ length: 30 }, (_, i) => candidates.filter(d => {
        const initial = expected[d.graphId];
        let cron = before && initial ? d.cron!.replace(/^\S+/, `*/${initial[1]}`) : d.cron!;
        if (hypotheticalBackup && hypothetical[d.graphId]) cron = cron.replace(/^\S+/, hypothetical[d.graphId]!);
        const at = start + i * 120_000;
        return [at - 60_000, at].some(ms => cronMatches(cron, new Date(ms), { timeZone: d.timeZone ?? 'Asia/Seoul' }));
      }).length));
    }
    for (const [id, [minute, period]] of Object.entries(expected)) {
      const d = rows.find(r => r.graphId === id);
      if (!d || d.cron !== `${minute} * * * *`) errors.push(`${id}: expected ${minute}, got ${d?.cron ?? 'missing'}`);
      if (d) {
        const hits = Array.from({ length: 120 }, (_, n) => n).filter(n => cronMatches(d.cron!, new Date(start + n * 60_000), { timeZone: d.timeZone ?? 'Asia/Seoul' }));
        if (hits.length !== 120 / period || hits.some((v, i) => i > 0 && v - hits[i - 1]! !== period)) errors.push(`${id}: period not ${period} minutes`);
      }
    }
    const facts = { before: peak(false, true), after: peak(false, false), withBackupBefore: peak(true, true), withBackupAfter: peak(true, false), hypotheticalBackupAfter: peak(true, false, true), ordinary: ordinary.length, rows: rows.length };
    ctx.recorder.event('scheduled-loops.peaks', facts);
    // Repository declarations, 03:00–03:59 KST on 2026-12-24: measured peak 11 (baseline 18).
    // Live registry and its externally declared loops are unavailable here; HQ's 27 is not this ceiling.
    if (facts.after > 11) errors.push(`ordinary peak ${facts.after} exceeds 11`);
    return errors.length ? simWorldFailure('schedule spread regression', `${errors.join('; ')}; ${JSON.stringify(facts)}`) : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SCHEDULED-LOOPS-SPREAD-MINUTES', title: 'Shipped ordinary loops spread their scheduler windows', run: scheduleFixture },
];
