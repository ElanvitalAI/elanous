import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from './index.js';
import { isLandTrainActor, isLandTrainStampWrite, landTrainMergeTarget, landTrainStampArgs, landTrainStampDecision } from './land-train-stamp.js';

const live = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
const H = 'b'.repeat(40);
const P = { context: 'elanous/land-train', lanes: ['land-graph', 'op-land-chain'] };

describe('MAIN-PROTECT-LAND-STAMP', () => {
  test('live policy names the stamp context and only existing lanes', () => {
    expect(live.landTrainStamp?.context).toBe('elanous/land-train');
    for (const l of live.landTrainStamp!.lanes) expect(live.lanes.some(x => x.name === l)).toBe(true);
  });

  test('policy refuses a stamp lane that is not a lane', () => {
    const text = readFileSync(ghGovernorPolicyPath(), 'utf8').replace('lanes: [land-graph, op-land-chain]', 'lanes: [nope]');
    expect(() => parseGhGovernorPolicy(text)).toThrow(/land_train_stamp\.lanes/);
  });

  test('train actors: land graph runs and op-land-chain · hands are not', () => {
    expect(isLandTrainActor(live, 'graph:land-graph/run-1')).toBe(true);
    expect(isLandTrainActor(live, 'actor:op-land-chain')).toBe(true);
    expect(isLandTrainActor(live, 'pane:w1:p2')).toBe(false);
    expect(isLandTrainActor(live, 'graph:release-loop/r')).toBe(false);
  });

  test('merge target needs a full head sha · repo flag carried', () => {
    expect(landTrainMergeTarget(['pr', 'merge', '12', '--squash', '--match-head-commit', H, '-R', 'o/r'])).toEqual({ pr: '12', head: H, repo: 'o/r' });
    expect(landTrainMergeTarget(['pr', 'merge', '12', '--squash'])).toBeNull();
    expect(landTrainMergeTarget(['pr', 'merge', '12', '--match-head-commit', 'abc'])).toBeNull();
    expect(landTrainStampArgs(P, { pr: '12', head: H, repo: null })).toContain(`repos/{owner}/{repo}/statuses/${H}`);
  });

  test('stamp write detection (fail-closed): any statuses endpoint · status read path passes', () => {
    const base = ['api', '-X', 'POST', `repos/o/r/statuses/${H}`, '-f', 'state=success'];
    expect(isLandTrainStampWrite(P, [...base, '-f', 'context=elanous/land-train'])).toBe(true);
    expect(isLandTrainStampWrite(P, [...base, '--field=context=elanous/land-train'])).toBe(true);
    expect(isLandTrainStampWrite(P, [...base, '--input', 'x.json'])).toBe(true);
    expect(isLandTrainStampWrite(P, [...base, '-f', 'context=ci/other'])).toBe(true);
    expect(isLandTrainStampWrite(P, ['pr', 'checks', '7'])).toBe(false);
    expect(isLandTrainStampWrite(P, ['api', 'repos/o/r/pulls?q=a%20b'])).toBe(true);
    expect(isLandTrainStampWrite(P, ['api', 'repos/o/r/pulls/7'])).toBe(false);
    expect(isLandTrainStampWrite(P, ['api', `repos/o/r/commits/${H}/status`])).toBe(false);
  });

  test('r1 bypass forms are stamp writes: query · trailing slash · host · case · -f=/-F= · @file/@- · attached short', () => {
    const forms: string[][] = [
      ['api', `repos/o/r/statuses/${H}?x=1`, '-f', 'context=elanous/land-train'],
      ['api', `repos/o/r/statuses/${H}/`, '-f', 'context=elanous/land-train'],
      ['api', `https://api.github.com/repos/o/r/statuses/${H}`, '-f', 'context=elanous/land-train'],
      ['api', `/REPOS/o/r//Statuses/${H.toUpperCase()}`, '-f', 'context=elanous/land-train'],
      ['api', `repos/o/r/statuses/${H}`, '-f=context=elanous/land-train'],
      ['api', `repos/o/r/statuses/${H}`, '-F=context=Elanous/Land-Train'],
      ['api', `repos/o/r/statuses/${H}`, '-Fcontext=elanous/land-train'],
      ['api', `repos/o/r/statuses/${H}`, '-F', 'context=@ctx.txt'],
      ['api', `repos/o/r/statuses/${H}`, '--field', 'context=@-'],
      ['api', `repos/o/r/statuses/${H}`, '--raw-field=CONTEXT= elanous/land-train '],
      ['api', `repos/o/r/statuses/${H}`, '--input=body.json'],
      ['api', `repos/o/r/statuses/${H}`, '-sf', 'context=elanous/land-train'],
      ['api', `repos/o/r/statuses/${H}`, '-if', 'context=elanous/land-train'],
      ['api', `repos/o/r/statuses/${H}`, '-sF', 'context=@file'],
      ['api', `repos/o/r/commits/../statuses/${H}`, '-f', 'context=elanous/land-train'],
      ['api', `repos/o/r/statuses/./${H}`, '-f', 'context=elanous/land-train'],
      ['api', `repos/o/r/statuse%73/${H}`, '-f', 'context=elanous/land-train'],
      ['api', '--method', 'GET', `repos/o/r/commits/${H}/statuses`],
      ['api', `repos/o/r/statuse%73/${H}?%`, '-f', 'state=success', '-f', 'context=elanous/land-train'],
      ['api', `repos/o/r/%%statuse%73/${H}%zz`],
      ['api', `repos/o/r/statuse%2573/${H}`],
    ];
    for (const f of forms) expect([f.join(' '), isLandTrainStampWrite(P, f)]).toEqual([f.join(' '), true]);
  });

  test('merge target: flags before the PR · -R=/-Ro/r forms · --match-head-commit=', () => {
    expect(landTrainMergeTarget(['pr', 'merge', '-R', 'o/r', '7', '--match-head-commit', H])).toEqual({ pr: '7', head: H, repo: 'o/r' });
    expect(landTrainMergeTarget(['pr', 'merge', '-R=o/r', '--squash', '7', `--match-head-commit=${H}`])).toEqual({ pr: '7', head: H, repo: 'o/r' });
    expect(landTrainMergeTarget(['pr', 'merge', '-Ro/r', '--subject', 's', '7', '--match-head-commit', H])).toEqual({ pr: '7', head: H, repo: 'o/r' });
    expect(landTrainMergeTarget(['pr', 'merge', '--match-head-commit', H, '--repo=o/r', '7'])).toEqual({ pr: '7', head: H, repo: 'o/r' });
  });

  test('decision: train merge → stamp · hand stamp → refuse · hand merge → pass · no policy → pass', () => {
    const merge = ['pr', 'merge', '9', '--squash', '--match-head-commit', H];
    expect(landTrainStampDecision(live, 'actor:op-land-chain', merge).kind).toBe('stamp');
    expect(landTrainStampDecision(live, 'pane:x', merge).kind).toBe('pass');
    const w = ['api', '-X', 'POST', `repos/o/r/statuses/${H}`, '-f', 'context=elanous/land-train'];
    expect(landTrainStampDecision(live, 'pane:x', w).kind).toBe('refuse');
    expect(landTrainStampDecision(live, 'graph:land-graph/r', w).kind).toBe('pass');
    expect(landTrainStampDecision({ ...live, landTrainStamp: undefined }, 'pane:x', w).kind).toBe('pass');
  });
});
