// Partial evidence: a midnight archive remains visible to the real recent-pull reader.
import { mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { appendDatedLedger } from '../../../kit/audit-ledger/dated.js';
import { join } from 'node:path';
import { readPulls } from '../../../steward/space/sources.js';
import { liveHandSwitchSources } from '../../../kit/work-pull/hand-switch-live.js';
import { defaultConditionProbes, lastOccurrence } from '../../../loops/trigger-conditions.js';
import { readLatestWorkNextCompletion } from '../../../seat/codex-hand-launch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-MOVE-ROTATION',
  title: 'Recent work pulls include dated history',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'steward');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'work-next.jsonl.2026-12-23'), '{"seat":"OLD","at":"2026-12-23T23:30:00.000Z"}\n');
    writeFileSync(join(dir, 'work-next.jsonl'), '{"seat":"NEW","at":"2026-12-24T00:10:00.000Z"}\n');
    const rows = readPulls(ctx.universeRoot, Date.parse('2026-12-24T00:15:00.000Z'));
    if (rows.OLD !== 1798068600000 || rows.NEW !== 1798071000000)
      return simWorldFailure('dated-pulls-missing', `dated-pulls-missing: ${JSON.stringify(rows)}`);
    // Separate processes contend on the real append/rotation door for both production ledger names.
    for (const name of ['work-next.jsonl', 'git-ref-hygiene.jsonl']) {
      const path = join(ctx.universeRoot, 'concurrent', name);
      mkdirSync(join(ctx.universeRoot, 'concurrent'), { recursive: true });
      writeFileSync(path, '{"id":"old"}\n');
      utimesSync(path, new Date('2020-01-01T12:00:00Z'), new Date('2020-01-01T12:00:00Z'));
      const modulePath = new URL('../../../kit/audit-ledger/dated.ts', import.meta.url).href;
      const runWriter = (prefix: string) => new Promise<number | null>((resolve, reject) => {
        const code = `import { appendDatedLedger } from ${JSON.stringify(modulePath)}; for(let i=0;i<50;i++) appendDatedLedger(${JSON.stringify(path)}, JSON.stringify({id:${JSON.stringify(prefix)}+i})+'\\n');`;
        const child = spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
        child.on('error', reject); child.on('exit', resolve);
      });
      const statuses = await Promise.all([runWriter('a'), runWriter('b')]);
      if (statuses.some(status => status !== 0)) return simWorldFailure('writer-failed', JSON.stringify(statuses));
      const files = readdirSync(join(ctx.universeRoot, 'concurrent')).filter(file => file === name || file === `${name}.2020-01-01`);
      const ids = files.flatMap(file => readFileSync(join(ctx.universeRoot, 'concurrent', file), 'utf8').trim().split('\n').map(line => JSON.parse(line).id));
      if (files.length !== 2 || ids.length !== 101 || new Set(ids).size !== 101 || !ids.includes('old'))
        return simWorldFailure('rotation-lost-lines', `${name}: ${files.length} files, ${ids.length} lines`);
      appendDatedLedger(path, '{"id":"after"}\n');
    }
    // The generic full-history occurrence reader is the outcome-check contract door.
    const history = join(ctx.universeRoot, 'history');
    mkdirSync(history, { recursive: true });
    for (const name of ['work-next.jsonl', 'git-ref-hygiene.jsonl']) {
      const path = join(history, name);
      writeFileSync(`${path}.2020-01-01`, '{"kind":"historic","at":"2020-01-01T01:00:00.000Z"}\n');
      writeFileSync(`${path}.2020-01-02`, '{"kind":"historic","at":"2020-01-02T01:00:00.000Z"}\n');
      writeFileSync(path, '{"kind":"current","at":"2020-01-03T01:00:00.000Z"}\n');
      const occurrence = await lastOccurrence({ ledger: path, match: { kind: 'historic' }, atField: 'at' }, defaultConditionProbes(), s => s);
      if (!('at' in occurrence) || occurrence.at !== 1577926800000)
        return simWorldFailure('history-invisible', `${name}: ${JSON.stringify(occurrence)}`);
    }
    writeFileSync(join(history, 'work-next.jsonl.2020-01-02.1'), '{"seat":"OLD","at":"2020-01-02T01:05:00.000Z","outcome":"claimed"}\n');
    const completion = readLatestWorkNextCompletion(join(history, 'work-next.jsonl'), 'OLD', Date.parse('2020-01-02T01:00:00Z'));
    if (completion?.outcome !== 'claimed') return simWorldFailure('completion-invisible', JSON.stringify(completion));
    const switchRows = liveHandSwitchSources(ctx.universeRoot).pulls();
    if (!switchRows.some(row => row.seat === 'OLD') || !switchRows.some(row => row.seat === 'NEW'))
      return simWorldFailure('hand-switch-history-invisible', `expected OLD and NEW; observed ${JSON.stringify(switchRows)}`);
    ctx.recorder.event('dated-pulls', { rows });
    return { ok: true };
  },
}];
