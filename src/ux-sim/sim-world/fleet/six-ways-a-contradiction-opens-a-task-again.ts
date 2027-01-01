import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runPattern } from '../../../kit/union-spec/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-CONTRADICTION-OPENS-A-TASK-AGAIN',
  title: 'A contradictory finding reopens a board task',
  async run(ctx) {
    const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'board' }, spec: {
      goal: 'Investigate a stopped service', bodies: { a: { needs: { verbs: ['make'] } } },
      topology: { pattern: 'blackboard', tasks: ['log', { name: 'analysis', waitsFor: ['log'] }, 'independent', { name: 'clock', waitsFor: ['analysis'] }], workers: [{ name: 'w', body: 'a' }], claimFor: '1s' },
      budgets: { wall: '5s', members: 1, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 },
    } }));
    if (Array.isArray(spec)) return simWorldFailure('valid fixture', JSON.stringify(spec));
    const calls: string[] = []; const prompts: string[] = [];
    const result = await runPattern(spec, { now: Date.now, record() {}, async launch({ task }) {
      const data = JSON.parse(task.prompt.split('DATA: ')[1]!.split('\n')[0]!); const name = data.task as string;
      calls.push(name); prompts.push(task.prompt);
      const count = calls.filter(x => x === name).length;
      const answer = name === 'log' ? (count === 1 ? 'wrong time' : 'corrected time') : name === 'analysis' ? (count === 1 ? 'old analysis' : 'new analysis') : name === 'clock' ? 'clock is nine hours off' : 'unrelated';
      return { ok: true, output: JSON.stringify({ answer, ...(name === 'clock' ? { contradicts: [{ task: 'log', finding: 'clock is nine hours off' }] } : {}) }) };
    } });
    ctx.recorder.event('board.result', { calls, board: result.board });
    if (result.board?.results.log !== 'corrected time' || !prompts.some((p, i) => calls[i] === 'log' && p.includes('clock is nine hours off')) || JSON.stringify(result.board?.before?.log) !== JSON.stringify([{ result: 'wrong time', reason: 'clock is nine hours off' }])) return simWorldFailure(`C1 expected corrected time, finding, and before; observed ${JSON.stringify({ calls, board: result.board })}`, 'C1 failed');
    if (JSON.stringify(calls) !== JSON.stringify(['log', 'analysis', 'independent', 'clock', 'log', 'analysis', 'clock']) || result.board?.results.analysis !== 'new analysis') return simWorldFailure(`C2 expected dependent reruns and new analysis; observed ${JSON.stringify({ calls, board: result.board })}`, 'C2 failed');
    const investigate = async (label: string, logTime: string) => {
      const root = join(ctx.universeRoot, `stopped-service-${label}`);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, 'service.json'), JSON.stringify({ service: 'payments', state: 'stopped' }));
      writeFileSync(join(root, 'service-log.json'), JSON.stringify({ event: 'shutdown-7', time: logTime }));
      writeFileSync(join(root, 'reference-log.json'), JSON.stringify({ event: 'shutdown-7', time: '2026-01-01T09:30:00.000Z' }));
      const board = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'incident' }, spec: {
        goal: 'Investigate the stopped payments service',
        bodies: { 'log-reader': { needs: { verbs: ['make'] } }, 'service-reader': { needs: { verbs: ['verify'] } }, 'clock-reader': { needs: { verbs: ['research'] } } },
        topology: { pattern: 'blackboard', tasks: ['log', { name: 'status', waitsFor: ['log'] }, { name: 'clock', waitsFor: ['status', 'log'] }], workers: [{ name: 'first', body: 'log-reader' }, { name: 'second', body: 'service-reader' }, { name: 'third', body: 'clock-reader' }], claimFor: '10s' },
        budgets: { wall: '30s', members: 3, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 },
      } }));
      if (Array.isArray(board)) throw new Error(`invalid incident board: ${JSON.stringify(board)}`);
      const observed: { worker: string; task: string; firstLog?: string; deltaHours?: number; finding?: string }[] = [];
      const result = await runPattern(board, { now: Date.now, record() {}, async launch({ needs, task }) {
        const data = JSON.parse(task.prompt.split('DATA: ')[1]!.split('\n')[0]!);
        const worker = needs.verbs[0]!;
        const firstLog = data.finished.log as string | undefined;
        const observation: typeof observed[number] = { worker, task: data.task, firstLog };
        observed.push(observation);
        if (data.task === 'log') {
          const log = JSON.parse(readFileSync(join(root, 'service-log.json'), 'utf8'));
          if (data.finding) log.time = JSON.parse(readFileSync(join(root, 'reference-log.json'), 'utf8')).time;
          return { ok: true, output: JSON.stringify({ answer: JSON.stringify(log) }) };
        }
        if (data.task === 'status') return { ok: true, output: JSON.stringify({ answer: readFileSync(join(root, 'service.json'), 'utf8') }) };
        const log = JSON.parse(firstLog!);
        const reference = JSON.parse(readFileSync(join(root, 'reference-log.json'), 'utf8'));
        if (log.event !== reference.event) return { ok: false, output: '' };
        const deltaHours = (Date.parse(log.time) - Date.parse(reference.time)) / 3_600_000;
        observation.deltaHours = deltaHours;
        if (!Number.isFinite(deltaHours)) return { ok: false, output: '' };
        const finding = deltaHours ? `clock is ${Math.abs(deltaHours)} hours ${deltaHours > 0 ? 'ahead' : 'behind'}` : undefined;
        observation.finding = finding;
        return { ok: true, output: JSON.stringify({ answer: finding ?? 'clock agrees', ...(finding ? { contradicts: [{ task: 'log', finding }] } : {}) }) };
      } });
      return { result, observed };
    };
    const incident = await investigate('skewed', '2026-01-01T18:30:00.000Z');
    const baseline = await investigate('aligned', '2026-01-01T09:30:00.000Z');
    if (incident.result.endReason !== 'done' || baseline.result.endReason !== 'done' || JSON.stringify(incident.result.attempts.slice(0, 3).map(x => x.who)) !== JSON.stringify(['pool-1', 'pool-2', 'pool-3']) || JSON.stringify(incident.observed.slice(0, 3).map(x => `${x.worker}:${x.task}`)) !== JSON.stringify(['make:log', 'verify:status', 'research:clock']) || incident.observed[2]?.firstLog !== '{"event":"shutdown-7","time":"2026-01-01T18:30:00.000Z"}' || incident.observed[2]?.deltaHours !== 9 || incident.observed[2]?.finding !== 'clock is 9 hours ahead' || incident.result.board?.before?.log?.[0]?.reason !== 'clock is 9 hours ahead' || incident.result.board?.results.log !== '{"event":"shutdown-7","time":"2026-01-01T09:30:00.000Z"}' || incident.result.board?.results.status !== '{"service":"payments","state":"stopped"}' || baseline.observed[2]?.deltaHours !== 0 || baseline.observed.length !== 3 || baseline.result.board?.before !== undefined) return simWorldFailure(`U1 expected three distinct workers, stopped service, nine-hour discovery and corrected log; aligned clocks must not reopen; observed ${JSON.stringify({ incident, baseline })}`, 'U1 failed');
    const overlapSpec = structuredClone(spec);
    if (overlapSpec.spec.topology.pattern !== 'blackboard') return simWorldFailure('expected blackboard', 'observed another topology');
    overlapSpec.spec.topology.tasks = ['a', 'b', { name: 'dependent', waitsFor: ['a', 'b'] }, { name: 'first', waitsFor: ['dependent'] }, { name: 'second', waitsFor: ['first'] }, 'unrelated'];
    const overlapCalls: string[] = [];
    const overlap = await runPattern(overlapSpec, { now: Date.now, record() {}, async launch({ task }) {
      const name = JSON.parse(task.prompt.split('DATA: ')[1]!.split('\n')[0]!).task as string;
      overlapCalls.push(name);
      const count = overlapCalls.filter(x => x === name).length;
      const contradicts = name === 'first' && count === 1 ? [{ task: 'a', finding: 'a is wrong' }] : name === 'second' && count === 1 ? [{ task: 'b', finding: 'b is wrong' }] : [];
      return { ok: true, output: JSON.stringify({ answer: `${name} ${count}`, contradicts }) };
    } });
    const dependentCalls = overlapCalls.filter(x => x === 'dependent').length;
    if (dependentCalls !== 2 || overlapCalls.filter(x => x === 'first').length !== 2 || overlapCalls.filter(x => x === 'unrelated').length !== 1 || overlap.board?.results.a !== 'a 2' || overlap.board?.results.b !== 'b 2' || overlap.board?.results.dependent !== 'dependent 2' || !overlap.board?.openPoints?.some(x => x.task === 'dependent' && x.finding.includes('b is wrong')) || !overlap.board?.openPoints?.some(x => x.task === 'first' && x.finding.includes('b is wrong'))) return simWorldFailure(`overlap expected both ancestors updated, each dependent at most twice, unrelated once, and open points for stale dependents; observed ${JSON.stringify({ overlapCalls, board: overlap.board })}`, 'overlap failed');
    const simultaneousSpec = structuredClone(spec);
    if (simultaneousSpec.spec.topology.pattern !== 'blackboard') return simWorldFailure('expected blackboard', 'observed another topology');
    simultaneousSpec.spec.topology.tasks = ['a', 'b', { name: 'dependent', waitsFor: ['a', 'b'] }, { name: 'detector', waitsFor: ['dependent'] }];
    const simultaneousCalls: string[] = [], simultaneousPrompts: string[] = [];
    const simultaneous = await runPattern(simultaneousSpec, { now: Date.now, record() {}, async launch({ task }) {
      const name = JSON.parse(task.prompt.split('DATA: ')[1]!.split('\n')[0]!).task as string;
      simultaneousCalls.push(name); simultaneousPrompts.push(task.prompt);
      const count = simultaneousCalls.filter(x => x === name).length;
      const contradicts = name === 'detector' && count === 1 ? [{ task: 'a', finding: 'a is wrong' }, { task: 'b', finding: 'b is wrong' }] : [];
      return { ok: true, output: JSON.stringify({ answer: `${name} ${count}`, contradicts }) };
    } });
    const dependentPrompt = simultaneousPrompts[simultaneousCalls.lastIndexOf('dependent')] ?? '';
    if (simultaneousCalls.filter(x => x === 'dependent').length !== 2 || simultaneous.board?.results.dependent !== 'dependent 2' || !dependentPrompt.includes('a is wrong') || !dependentPrompt.includes('b is wrong') || simultaneous.board?.openPoints?.length) return simWorldFailure(`simultaneous overlap expected one dependent rerun with both findings and no open point; observed ${JSON.stringify({ simultaneousCalls, board: simultaneous.board, dependentPrompt })}`, 'simultaneous overlap failed');
    const concurrentSpec = structuredClone(spec);
    if (concurrentSpec.spec.topology.pattern !== 'blackboard') return simWorldFailure('expected blackboard', 'observed another topology');
    concurrentSpec.spec.topology.tasks = ['a', 'b', { name: 'dependent', waitsFor: ['a', 'b'] }, { name: 'first', waitsFor: ['dependent'] }, { name: 'second', waitsFor: ['b'] }];
    concurrentSpec.spec.topology.workers = [{ name: 'w1', body: 'a' }, { name: 'w2', body: 'a' }, { name: 'w3', body: 'a' }];
    concurrentSpec.spec.budgets.members = 3;
    let releaseSecond!: () => void, releaseDependent!: () => void;
    const secondGate = new Promise<void>(resolve => { releaseSecond = resolve; });
    const dependentGate = new Promise<void>(resolve => { releaseDependent = resolve; });
    const concurrentCalls: string[] = [];
    const concurrent = await runPattern(concurrentSpec, { now: Date.now, record() {}, async launch({ task }) {
      const name = JSON.parse(task.prompt.split('DATA: ')[1]!.split('\n')[0]!).task as string;
      concurrentCalls.push(name);
      const count = concurrentCalls.filter(x => x === name).length;
      if (name === 'second' && count === 1) await secondGate;
      if (name === 'dependent' && count === 2) { releaseSecond(); await dependentGate; }
      if (name === 'b' && count === 2) releaseDependent();
      const contradicts = name === 'first' && count === 1 ? [{ task: 'a', finding: 'a is wrong' }] : name === 'second' && count === 1 ? [{ task: 'b', finding: 'b is wrong' }] : [];
      return { ok: true, output: JSON.stringify({ answer: `${name} ${count}`, contradicts }) };
    } });
    if (concurrentCalls.filter(x => x === 'dependent').length !== 2 || !concurrent.board?.openPoints?.some(x => x.task === 'dependent' && x.finding.includes('b is wrong')) || concurrent.board?.results.dependent !== undefined) return simWorldFailure(`concurrent overlap expected two dependent attempts, an open point and no stale result; observed ${JSON.stringify({ concurrentCalls, board: concurrent.board })}`, 'concurrent overlap failed');
    const cycleSpec = structuredClone(spec);
    if (cycleSpec.spec.topology.pattern !== 'blackboard') return simWorldFailure('expected blackboard', 'observed another topology');
    cycleSpec.spec.topology.tasks = ['a', 'b'];
    const cycleCalls: string[] = [];
    const cycle = await runPattern(cycleSpec, { now: Date.now, record() {}, async launch({ task }) {
      const name = JSON.parse(task.prompt.split('DATA: ')[1]!.split('\n')[0]!).task as string;
      cycleCalls.push(name);
      const count = cycleCalls.filter(x => x === name).length;
      const contradicts = name === 'b' ? [{ task: 'a', finding: 'b disagrees with a' }] : count === 2 ? [{ task: 'b', finding: 'a disagrees with b' }] : [];
      return { ok: true, output: JSON.stringify({ answer: `${name} ${count}`, contradicts }) };
    } });
    if (JSON.stringify(cycleCalls) !== JSON.stringify(['a', 'b', 'a', 'b']) || JSON.stringify(cycle.board?.openPoints) !== JSON.stringify([{ task: 'a', finding: 'b disagrees with a' }, { task: 'b', finding: 'a disagrees with b' }])) return simWorldFailure(`E1 expected one rerun each and both open points; observed ${JSON.stringify({ cycleCalls, board: cycle.board })}`, 'E1 failed');
    return { ok: true };
  },
}];