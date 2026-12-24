// Main already supports this cell. Exercise the canvas API and real runner with Play's fake boundaries.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Command } from 'commander';
import { parse as parseYaml } from 'yaml';
import { registerGraphCommands } from '../../../graph-runner/graph-cli.js';
import { readGraphRun } from '../../../graph-runner/runner.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { decideGraphApproval } from '../../../graph-runner/runner.js';
import { loadGraphApprovalA3Policy } from '../../../graph-runner/graph-approval-card.js';
import { WEAVE_PLAY_ROUTES, type PlayRequest, type PlayResponse } from '../../../nexus/api/weave-play-wire.js';
import { parseAssumptions } from '../../simkit/assumptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-WEAVE-PLAY-BREAKPOINT-INPUT',
  title: 'One Play breakpoint and one input replacement persist one intervention',
  async run(ctx) {
    const fixtures = join(import.meta.dir, '../../../graph-v2/play/fixtures');
    const yaml = readFileSync(join(fixtures, 'weave-play-demo.yaml'), 'utf8');
    const approvalNodes = (parseYaml(yaml) as { nodes: { id: string; type: string }[] }).nodes.filter(node => node.type === 'hitl');
    if (approvalNodes.length !== 1) throw new Error('expected exactly one approval node in the Play fixture');
    const approvalNode = approvalNodes[0]!.id;
    const assumptions = parseAssumptions(readFileSync(join(fixtures, 'weave-play-demo.play.yaml'), 'utf8'));
    const route = WEAVE_PLAY_ROUTES.play('weave-play-demo');
    const requestPlay = async (ask: PlayRequest) => {
      const response = await handleWeavePlay('POST', route, new Request('https://sim.invalid/play', {
        method: 'POST', body: JSON.stringify({ yaml, assumptions, ...ask }),
      }), { root: ctx.universeRoot });
      return { status: response.status, body: await response.json() as PlayResponse };
    };
    const play = async (ask: PlayRequest) => {
      const { status, body } = await requestPlay(ask);
      if (status !== 200 || !body.ok) throw new Error(`Play refused: ${JSON.stringify(body)}`);
      return body.play;
    };
    const undecided = await play({});
    if (undecided.status !== 'needs-human' || undecided.outputs.length !== 0) throw new Error('no-decision setup did not stop');
    const undecidedDir = join(ctx.universeRoot, 'weave-play', undecided.playId);
    const undecidedLedger = readFileSync(join(undecidedDir, 'play.jsonl'), 'utf8');
    const noDecision = await requestPlay({ continuePlayId: undecided.playId });
    if (noDecision.status !== 400 || noDecision.body.ok ||
        noDecision.body.error !== `approval-decision-missing: run=${undecided.runId} node=approve-post visit=1` ||
        readFileSync(join(undecidedDir, 'play.jsonl'), 'utf8') !== undecidedLedger)
      throw new Error(`no decision: expected refusal without effects, got status=${noDecision.status}`);
    for (const kind of ['rejected', 'expired'] as const) {
      const subject = await play({});
      if (subject.status !== 'needs-human' || subject.outputs.length !== 0)
        throw new Error(`${kind}: Play did not stop at approval`);
      const subjectDir = join(ctx.universeRoot, 'weave-play', subject.playId);
      const subjectRecord = JSON.parse(readFileSync(join(subjectDir, 'play.json'), 'utf8')) as { runGraphId: string };
      const decide = () => decideGraphApproval(subjectRecord.runGraphId, subject.runId,
        kind === 'rejected' ? 'rejected' : 'approved', 'person', join(subjectDir, 'state'),
        { nodeId: approvalNode, visit: 1 });
      if (kind === 'expired') {
        const realDate = globalThis.Date;
        const offset = loadGraphApprovalA3Policy().staleApprovalMs + 1000;
        globalThis.Date = new Proxy(realDate, {
          construct(target, args, newTarget) {
            return args.length ? Reflect.construct(target, args, newTarget) : new target(realDate.now() - offset);
          },
        });
        try { decide(); } finally { globalThis.Date = realDate; }
      } else decide();
      const before = readFileSync(join(subjectDir, 'play.jsonl'), 'utf8');
      const refused = await requestPlay({ continuePlayId: subject.playId });
      const expectedError = kind === 'rejected' ? 'approval-rejected' : 'approval-expired';
      if (refused.status !== 400 || refused.body.ok || refused.body.error !== expectedError ||
          readFileSync(join(subjectDir, 'play.jsonl'), 'utf8') !== before)
        throw new Error(`${kind}: expected ${expectedError} without effects, got status=${refused.status}`);
    }
    for (const kind of ['node', 'visit'] as const) {
      const secondNode = '  - id: approve-again\n    type: hitl\n    hitl: { options: [{ key: y, exit: approved }, { key: N, exit: rejected, default: true }] }\n';
      const variant = kind === 'node'
        ? yaml.replace('  - { id: notify,', `${secondNode}  - { id: notify,`)
          .replace('map: { approved: notify, rejected: done }', 'map: { approved: approve-again, rejected: done }')
          .replace('  - { from: notify,', '  - { from: approve-again, on: outcome, map: { approved: notify, rejected: done } }\n  - { from: notify,')
        : yaml.replace('    type: hitl\n', '    type: hitl\n    max_visits: 2\n')
          .replace('  - { id: notify,', '  - { id: again, type: judge }\n  - { id: notify,')
          .replace('map: { approved: notify, rejected: done }', 'map: { approved: again, rejected: done }')
          .replace('  - { from: notify,', '  - { from: again, on: outcome, map: { ok: approve-post, fail: done } }\n  - { from: notify,');
      const first = await play({ yaml: variant });
      if (first.status !== 'needs-human' || first.outputs.length !== 0) throw new Error(`${kind}: first approval not reached`);
      const subjectDir = join(ctx.universeRoot, 'weave-play', first.playId);
      const rec = JSON.parse(readFileSync(join(subjectDir, 'play.json'), 'utf8')) as { runGraphId: string };
      decideGraphApproval(rec.runGraphId, first.runId, 'approved', 'person', join(subjectDir, 'state'),
        { nodeId: approvalNode, visit: 1 });
      const second = await play({ yaml: variant, continuePlayId: first.playId });
      const state = JSON.parse(readFileSync(join(subjectDir, 'state', 'graph-runs', rec.runGraphId, `${first.runId}.json`), 'utf8')) as
        { pending?: { nodeId: string }; path: string[] };
      const expectedNode = kind === 'node' ? 'approve-again' : 'approve-post';
      const expectedVisit = kind === 'node' ? 1 : 2;
      if (second.status !== 'needs-human' || second.runId !== first.runId || second.outputs.length !== 0 ||
          state.pending?.nodeId !== expectedNode || state.path.filter(node => node === expectedNode).length !== expectedVisit)
        throw new Error(`${kind}: wrong second approval ${JSON.stringify({ second, pending: state.pending, path: state.path })}`);
      const before = readFileSync(join(subjectDir, 'play.jsonl'), 'utf8');
      const refused = await requestPlay({ yaml: variant, continuePlayId: first.playId });
      if (refused.status !== 400 || refused.body.ok || refused.body.error !== `approval-decision-missing: run=${first.runId} node=${expectedNode} visit=${expectedVisit}` ||
          readFileSync(join(subjectDir, 'play.jsonl'), 'utf8') !== before)
        throw new Error(`${kind}: earlier approval allowed a different ${kind}: status=${refused.status}`);
    }
    const source = await play({});
    const target = await play({});
    if (source.status !== 'needs-human' || target.status !== 'needs-human' || source.runId === target.runId ||
        source.outputs.length !== 0 || target.outputs.length !== 0) throw new Error('different-run setup did not stop twice');
    const sourceDir = join(ctx.universeRoot, 'weave-play', source.playId);
    const targetDir = join(ctx.universeRoot, 'weave-play', target.playId);
    const sourceRecord = JSON.parse(readFileSync(join(sourceDir, 'play.json'), 'utf8')) as { runGraphId: string };
    decideGraphApproval(sourceRecord.runGraphId, source.runId, 'approved', 'person', join(sourceDir, 'state'),
      { nodeId: approvalNode, visit: 1 });
    const targetLedger = readFileSync(join(targetDir, 'play.jsonl'), 'utf8');
    const wrongRun = await requestPlay({ continuePlayId: target.playId });
    if (wrongRun.status !== 400 || wrongRun.body.ok || wrongRun.body.error !== `approval-decision-missing: run=${target.runId} node=approve-post visit=1` ||
        readFileSync(join(targetDir, 'play.jsonl'), 'utf8') !== targetLedger)
      throw new Error(`different run approval was accepted: ${JSON.stringify(wrongRun)}`);
    const targetRecord = JSON.parse(readFileSync(join(targetDir, 'play.json'), 'utf8')) as { runGraphId: string };
    const targetStatePath = join(targetDir, 'state', 'graph-runs', targetRecord.runGraphId, `${target.runId}.json`);
    const targetStateText = readFileSync(targetStatePath, 'utf8');
    for (const identity of ['run', 'node'] as const) {
      const mismatchedState = JSON.parse(targetStateText) as { runId: string; pending: { nodeId: string } };
      if (identity === 'run') mismatchedState.runId = source.runId;
      else mismatchedState.pending.nodeId = 'approve-again';
      writeFileSync(targetStatePath, JSON.stringify(mismatchedState));
      try {
        const mismatch = await requestPlay({ continuePlayId: target.playId });
        if (mismatch.status !== 400 || mismatch.body.ok || mismatch.body.error !== 'approval-run-node-visit-mismatch' ||
            readFileSync(join(targetDir, 'play.jsonl'), 'utf8') !== targetLedger)
          throw new Error(`wrong ${identity} state was not refused: status=${mismatch.status} error=${mismatch.body.ok ? 'none' : mismatch.body.error}`);
      } finally { writeFileSync(targetStatePath, targetStateText); }
    }
    const racing = await Promise.all([
      requestPlay({ continuePlayId: source.playId }), requestPlay({ continuePlayId: source.playId }),
    ]);
    const successes = racing.filter(item => item.status === 200 && item.body.ok);
    const failures = racing.filter(item => item.status === 400 && !item.body.ok && item.body.error === 'approval-already-used');
    if (successes.length !== 1 || failures.length !== 1 ||
        !successes[0]!.body.ok || successes[0]!.body.play.status !== 'done' ||
        successes[0]!.body.play.outputs.filter(output => output.kind === 'message').length !== 1)
      throw new Error(`simultaneous reuse: expected one success and one approval-already-used; got ${successes.length} successes, ${failures.length} refusals`);
    const raceStart = await play({ stopBefore: 'notify' });
    if (raceStart.status !== 'needs-human') throw new Error('breakpoint race did not stop for approval');
    const raceDir = join(ctx.universeRoot, 'weave-play', raceStart.playId);
    const raceRecord = JSON.parse(readFileSync(join(raceDir, 'play.json'), 'utf8')) as { runGraphId: string };
    decideGraphApproval(raceRecord.runGraphId, raceStart.runId, 'approved', 'person', join(raceDir, 'state'),
      { nodeId: approvalNode, visit: 1 });
    const racePause = await play({ continuePlayId: raceStart.playId, stopBefore: 'notify' });
    if (racePause.status !== 'paused' || racePause.pausedAt !== 'notify' || racePause.outputs.length !== 0)
      throw new Error('breakpoint race did not pause before notify');
    const breakpointRace = await Promise.all([
      requestPlay({ continuePlayId: raceStart.playId }), requestPlay({ continuePlayId: raceStart.playId }),
    ]);
    const breakpointSuccess = breakpointRace.filter(item => item.status === 200 && item.body.ok);
    const breakpointRefused = breakpointRace.filter(item => item.status === 400 && !item.body.ok && item.body.error === 'play-already-continuing');
    if (breakpointSuccess.length !== 1 || breakpointRefused.length !== 1 || !breakpointSuccess[0]!.body.ok ||
        breakpointSuccess[0]!.body.play.outputs.filter(output => output.kind === 'message').length !== 1)
      throw new Error(`breakpoint reuse: expected one notify and one refusal, got ${breakpointSuccess.length} successes and ${breakpointRefused.length} refusals`);
    // The other side of the approval (#53871): a breakpoint before it takes one replacement and then still stops for the person.
    const early = await play({ stopBefore: 'worth-posting' });
    const earlyDir = join(ctx.universeRoot, 'weave-play', early.playId);
    const earlyRows = () => readFileSync(join(earlyDir, 'play.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const earlyBefore = earlyRows().filter(row => row.kind === 'intervention').length;
    const earlyResumed = await play({ continuePlayId: early.playId,
      override: { node: 'worth-posting', with: { prior: 'Replacement input' }, why: 'Try a shorter note' } });
    const rowsOfEarly = earlyRows(), changed = rowsOfEarly.filter(row => row.kind === 'intervention');
    const edited = parseYaml(readFileSync(join(earlyDir, 'graph.edit-1.yaml'), 'utf8'));
    const earlyActual = {
      appliedInput: edited.nodes.find((node: { id: string }) => node.id === 'worth-posting')?.with,
      paused: { status: early.status, at: early.pausedAt, outputs: early.outputs.length, input: early.pausedWith, interventions: earlyBefore },
      starts: rowsOfEarly.filter(row => row.kind === 'start').length,
      pauses: rowsOfEarly.filter(row => row.kind === 'result' && row.status === 'paused').length,
      replacements: changed.map(row => ({ seq: row.seq, node: row.node, before: row.before, after: row.after })),
      samePlay: earlyResumed.playId === early.playId && rowsOfEarly.every(row => row.playId === early.playId),
      resumed: { status: earlyResumed.status, interventions: earlyResumed.interventions.length, outputs: earlyResumed.outputs, liveCalls: earlyResumed.llmCalls.live },
    };
    const earlyExpected = {
      appliedInput: { prior: 'Replacement input' },
      paused: { status: 'paused', at: 'worth-posting', outputs: 0, input: { prior: '$summarize.result' }, interventions: 0 },
      starts: 1,
      pauses: 1,
      replacements: [{ seq: 1, node: 'worth-posting', before: { prior: '$summarize.result' }, after: { prior: 'Replacement input' } }],
      samePlay: true,
      resumed: { status: 'needs-human', interventions: 1, outputs: [], liveCalls: 0 },
    };
    if (!isDeepStrictEqual(earlyActual, earlyExpected))
      return simWorldFailure(`A replacement before the approval must be applied once and then stop for the person: expected ${JSON.stringify(earlyExpected)}, observed ${JSON.stringify(earlyActual)}`, 'Breakpoint before the approval');
    const awaiting = await play({ stopBefore: 'notify' });
    if (awaiting.status !== 'needs-human' || awaiting.outputs.length !== 0)
      throw new Error(`approval did not stop before notify: ${JSON.stringify(awaiting)}`);
    const dir = join(ctx.universeRoot, 'weave-play', awaiting.playId);
    const record = JSON.parse(readFileSync(join(dir, 'play.json'), 'utf8')) as { runGraphId: string };
    const beforeDecision = readFileSync(join(dir, 'play.jsonl'), 'utf8');
    const missing = await requestPlay({ continuePlayId: awaiting.playId });
    if (missing.status !== 400 || missing.body.ok || missing.body.error !== `approval-decision-missing: run=${awaiting.runId} node=approve-post visit=1` ||
        readFileSync(join(dir, 'play.jsonl'), 'utf8') !== beforeDecision)
      throw new Error(`missing decision was not refused without effects: ${JSON.stringify(missing)}`);
    const stateRoot = join(dir, 'state');
    const cli = new Command();
    registerGraphCommands(cli, { root: stateRoot });
    const cliLines: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    const originalExitCode = process.exitCode;
    try {
      console.log = (...args: unknown[]) => { cliLines.push(args.map(String).join(' ')); };
      console.error = (...args: unknown[]) => { cliLines.push(args.map(String).join(' ')); };
      process.exitCode = 0;
      await cli.parseAsync(['graph', 'approve', record.runGraphId, awaiting.runId, '--by', 'person'], { from: 'user' });
      if (process.exitCode !== 0 || !cliLines.includes(`${record.runGraphId} ${awaiting.runId}: approved`))
        throw new Error(`graph approve CLI failed: ${cliLines.join('; ')}`);
    } finally {
      console.log = originalLog;
      console.error = originalError;
      process.exitCode = originalExitCode;
    }
    const decision = readGraphRun(record.runGraphId, awaiting.runId, stateRoot);
    if (decision.pending?.nodeId !== approvalNode || decision.pending.decision !== 'approved')
      throw new Error(`approval decision mismatch: ${JSON.stringify(decision.pending)}`);
    const paused = await play({ continuePlayId: awaiting.playId, stopBefore: 'notify' });
    const ledger = () => readFileSync(join(ctx.universeRoot, 'weave-play', paused.playId, 'play.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const beforeRows = ledger();
    const resumed = await play({ continuePlayId: paused.playId,
      override: { node: 'notify', with: { text: 'Replacement input' }, why: 'Try a shorter note' } });
    const rows = ledger();
    const afterCompletion = readFileSync(join(dir, 'play.jsonl'), 'utf8');
    const repeated = await requestPlay({ continuePlayId: awaiting.playId });
    if (repeated.status !== 400 || repeated.body.ok || !repeated.body.error.startsWith('play-not-paused:') ||
        readFileSync(join(dir, 'play.jsonl'), 'utf8') !== afterCompletion ||
        resumed.outputs.filter(output => output.kind === 'message').length !== 1)
      throw new Error(`reused decision was not refused without effects: ${JSON.stringify(repeated)}`);
    const interventions = rows.filter(row => row.kind === 'intervention');
    const actual = {
      paused: { status: paused.status, at: paused.pausedAt, outputs: paused.outputs.length,
        input: paused.pausedWith, interventions: beforeRows.filter(row => row.kind === 'intervention').length },
      starts: rows.filter(row => row.kind === 'start').length,
      pauses: rows.filter(row => row.kind === 'result' && row.status === 'paused').length,
      replacements: interventions.map(row => ({ seq: row.seq, node: row.node, before: row.before, after: row.after })),
      interventionRows: interventions.length,
      samePlay: resumed.playId === paused.playId && rows.every(row => row.playId === paused.playId),
      resumed: { status: resumed.status, interventions: resumed.interventions.length,
        outputs: resumed.outputs.map(output => ({ kind: output.kind, body: output.body })), liveCalls: resumed.llmCalls.live },
    };
    const expected = {
      paused: { status: 'paused', at: 'notify', outputs: 0,
        input: { channel: 'team', text: '$summarize.result.ref' }, interventions: 0 },
      starts: 1,
      pauses: 1,
      replacements: [{ seq: 1, node: 'notify', before: { channel: 'team', text: '$summarize.result.ref' },
        after: { channel: 'team', text: 'Replacement input' } }],
      interventionRows: 1,
      samePlay: true,
      resumed: { status: 'done', interventions: 1,
        outputs: [{ kind: 'message', body: 'Replacement input' }], liveCalls: 0 },
    };
    ctx.recorder.event('play.breakpoint-input', { actual, expected });
    return isDeepStrictEqual(actual, expected) ? { ok: true }
      : simWorldFailure(JSON.stringify({ actual, expected }), 'Breakpoint input or ledger mismatch');
  },
}];
