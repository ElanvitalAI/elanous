// FLEET-LAUNCH-DOOR — a body that cannot work here is stopped at the launch door and is not a failure. Real: the batch command, the batch run, git
// and the conductor's harvest. Synthetic: the bodies, the lease desk and the host's answer.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairAttemptOf } from '../../../land-graph/repair-attempt.js';
import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { acquireLease, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { buildHas, judgeLaunch } from '../../../worker/launch-door.js';
import { quotation } from '../../../worker/goal-quotation.js';
import { handoverNote, noteForNextBody, readHandoverNote } from '../../../worker/handover-note.js';
import { goalFactReader } from '../../../kit/fleet-conductor/goal-facts.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'FLEET-LAUNCH-DOOR', START = '2026-12-23T00:00:00.000Z';
const proof = { kind: 'sim', ref: `fleet/${CELL}`, status: 'new', driver: 'real' };
const contract = { contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim: 'The door answers', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'An old build', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'A launch', proof }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL, title: 'No input, a cell already worked, an old build and no room stop at the launch door and count as no failure',
  async run(ctx) {
    const root = ctx.universeRoot;
    // 1. The batch command: a goal without a contract and one whose build this host does not know never reach a body.
    const goals = join(root, 'goals.json');
    writeFileSync(goals, JSON.stringify([{ id: 'ok', goal: 'Work', contract }, { id: 'bare', goal: 'Work' }, { id: 'ahead', goal: 'Work', contract, build: 'f'.repeat(40) }]));
    const preload = join(root, 'host.ts'), tree = join(import.meta.dir, '../../../..');
    writeFileSync(preload, `import { spyOn } from 'bun:test';
      import * as batch from ${JSON.stringify(join(tree, 'src/worker/fleet-batch.ts'))}; import * as hq from ${JSON.stringify(join(tree, 'src/worker/fleet-hq.ts'))}; import * as brain from ${JSON.stringify(join(tree, 'src/kit/brain-supply/index.ts'))};
      spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: process.env.SIM_ROLE, hqHost: 'hq', remote: () => false });
      spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'pad-1', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 60000 });
      spyOn(brain, 'brainReceiptFor').mockImplementation(async () => { console.error('BRAIN ASKED'); return { ok: false, refused: 'synthetic', attempts: process.env.SIM_ACCOUNT ? [{ brain: 'terra-third', model: 'm', ok: false, toolCalls: 0, reason: 'Codex account refused: default — not for this work' }, ...(process.env.SIM_ACCOUNT === 'mixed' ? [{ brain: 'other', model: 'm', ok: false, toolCalls: 0, reason: 'no answer in 60 s' }] : [])] : [] }; });`);
    let account = '';
    const command = async (file: string, role: string, ...more: string[]) => {
      const cli = await simCli(['fleet', 'batch', '--goals-file', file, '--json', ...more], { mode: 'spawn', allowPaths: [['fleet', 'batch']], stateRoot: root, configRoot: join(root, 'config'), env: { BUN_OPTIONS: `--preload ${preload}`, SIM_ROLE: role, SIM_ACCOUNT: account } });
      const said = (JSON.parse(cli.stdout) as { envelopes: { id: string; state: string; refusal?: string }[] }).envelopes;
      return { said: said.map(e => [e.id, e.state, e.refusal ?? null]), brain: cli.stderr.includes('BRAIN ASKED') };
    };
    assert.deepEqual((await command(goals, 'other', '--dry-run')).said, [['bare', 'refused', 'no-input'], ['ahead', 'refused', 'old-build'], ['ok', 'planned', null]]);
    // HQ sends the body on: its own build says nothing about the host that will run it. That host asks again.
    assert.deepEqual((await command(goals, 'hq', '--dry-run')).said.filter(x => x[2]), [['bare', 'refused', 'no-input']]);
    // A cell somebody holds is answered before any brain is asked; a free one goes on to the brain.
    const lease = (cell: string) => { const file = join(root, `${cell}.json`); writeFileSync(file, JSON.stringify([{ id: cell, goal: 'Work', contract, cell, files: ['a.test.ts'] }])); return file; };
    const got = acquireLease(fileLeaseStore(join(root, 'config', 'nexus', 'cell-writer-leases.jsonl')), { version: 'fleet', cell: 'CELL-HELD', seat: 'another-seat', worktree: '', head: 'unknown', nowMs: Date.now() }, 45);
    assert.equal(got.ok, true);
    assert.deepEqual(await command(lease('CELL-HELD'), 'other'), { said: [['CELL-HELD', 'refused', 'already-running']], brain: false });
    assert.equal((await command(lease('CELL-FREE'), 'other')).brain, true);

    // The host may not use the account of the brain: another host is asked. A brain that only did not answer says nothing about an account.
    for (const [mode, code] of [['only', 'no-account'], ['mixed', null]] as const) { account = mode; assert.deepEqual((await command(lease('CELL-FREE'), 'other')).said, [['CELL-FREE', 'refused', code]], mode); }
    account = '';
    // A check with a deletion in it is refused by the guard inside the body, where nobody can allow it. A deletion somewhere else,
    // or a command that the goal explicitly forbids, is no such check.
    // Words around the command change nothing: «Do not skip tests and run X» also begins with a prohibition.
    const told = join(root, 'told.json'), fence = '```';
    writeFileSync(told, JSON.stringify([
      { id: 'inline', goal: 'Verify: `d=$(mktemp -d); HOME="$d" bun test ./a.test.ts; rm -r "$d"`', contract }, { id: 'block', goal: `Run\n${fence}sh\neln sim run a/B\nbun test ./a.test.ts && rm -rf out\n${fence}`, contract },
      { id: 'words', goal: 'The cleaner runs `rm -rf <folder>` too early. Do not add `rm -r` to a check. Verify: `bun test ./a.test.ts`', contract }, { id: 'one-file', goal: 'Verify: `bun test ./a.test.ts; rm out.txt`', contract },
      { id: 'two-lines', goal: `Run this.\n${fence}sh\nbun test ./a.test.ts\nrm -r out\n${fence}`, contract }, { id: 'bare', goal: 'Then run bun test ./a.test.ts; rm -r out and report.', contract },
      { id: 'two-spans', goal: 'Run `bun test ./a.test.ts`, then `rm -rf out`.', contract }, { id: 'other-forbidden', goal: 'Do not stop; run `bun test ./a.test.ts; rm -r out`', contract },
      { id: 'bare-lines', goal: 'Check it like this\nbun test ./a.test.ts\nrm -r out\nand report.', contract }, { id: 'bare-list', goal: 'Verify:\n- $ bun test ./a.test.ts\n- $ rm -rf out', contract }, { id: 'blank-between', goal: 'Check it like this\nbun test ./a.test.ts\n\nrm -r out\nand report.', contract },
      ...['env rm -r out', 'command rm -rf out', 'ls old | xargs rm -r', '/bin/rm -r out', 'if true; then env rm -rf out; fi'].map((line, n) => ({ id: `other-program-${n}`, goal: `Check it like this\nbun test ./a.test.ts\n${line}\nand report.`, contract })),
      { id: 'env-in-line', goal: 'Verify: `bun test ./a.test.ts; env rm -r out`', contract }, { id: 'never-after', goal: 'Run `bun test ./a.test.ts`, never `rm -r out`.', contract },
      { id: 'forbidden-lines', goal: 'Never run these:\nbun test ./a.test.ts\nrm -r out\n\nRun bun test ./a.test.ts.', contract }, { id: 'apart', goal: 'bun test ./a.test.ts\nThe old cleaner is wrong here.\nrm -r out is what it ran.', contract },
      { id: 'forbidden', goal: 'Do not run `bun test ./a.test.ts; rm -r out`. Run `bun test ./a.test.ts`.', contract }, { id: 'forbidden-only', goal: 'Do not run `bun test ./a.test.ts; rm -r out`.', contract },
      { id: 'forbidden-block', goal: `Never run this:\n${fence}sh\nbun test ./a.test.ts\nrm -r out\n${fence}`, contract },
      { id: 'forbids-other', goal: 'Do not skip tests and run bun test ./a.test.ts; rm -r out', contract }, { id: 'double-neg', goal: 'Do not forget to run `bun test ./a.test.ts; rm -r out`.', contract },
      { id: 'dot-path', goal: 'Check it like this\nbun test .\nrm -r out\nand report.', contract }]));
    assert.deepEqual((await command(told, 'other', '--dry-run')).said, [['inline', 'refused', 'no-input'], ['block', 'refused', 'no-input'], ...['two-lines', 'bare', 'two-spans', 'other-forbidden', 'bare-lines', 'bare-list', 'blank-between', ...[0, 1, 2, 3, 4].map(n => `other-program-${n}`), 'env-in-line', 'forbids-other', 'double-neg', 'dot-path'].map(id => [id, 'refused', 'no-input']),
      ...['words', 'one-file', 'never-after', 'forbidden-lines', 'apart', 'forbidden', 'forbidden-only', 'forbidden-block'].map(id => [id, 'planned', null])]);
    // A-QUOTATION-IS-NOT-AN-ORDER: what our own code shows a body is marked where it is written, and only that is left out here. The real writers: the
    // note of the earlier body, the failure record and how the earlier attempt ended.
    const ran = 'bun test ./a.test.ts; rm -rf out', order = `Verify: \`${ran}\``, whole = quotation(ran), ownName = whole.split('\n')[0]!.slice(3), quoted = join(root, 'quoted.json');
    const noted = noteForNextBody(readHandoverNote(handoverNote('g', { plan: 'go on', tried: [`Bash ${ran}`] })!, 'g')!);
    const cell = (body: string): string => goalFactReader({ failureFacts: () => new Map([['X', { kind: 'pr', status: 'routed', ref: '7', line: 'focused exit 1', evidence: `(pass) ${ran}` }]]),
      cellBodies: () => new Map([['FU-RECOVERY-X', body]]) } as never).text({ id: 'FU-RECOVERY-X', version: '0.0.0' } as never, 'Repair it.', `the last body ran ${fence}\n${ran}`);
    const starts = { note: `${noted}\n\nWork`, record: cell('Repair the cause.'), 'its own name inside': `${quotation(`${ran}\n${fence}\n${ran}\n${whole}\n${fence}${ownName}`)}\nWork`, 'after a closed fence': `${fence}sh\nls\n${fence}\n${whole}\nWork`, 'two of them': `${whole}\n${whole}\nWork` };
    const stops = { 'an order beside it': `${whole}\n${order}`, 'the cell body orders it': cell(order), 'a fence without a name': `${fence}\n${ran}\n${fence}`, 'almost its name': whole.replace(ownName, `${ownName}s`), 'more after its name': whole.replace(ownName, `${ownName} x`),
      'never closed': whole.slice(0, -4), 'closed by a forged end': `${fence}${ownName}\nold output\n${fence}\n${ran}\n${fence}`, 'a backtick inside': `${fence}${ownName}\n${order}\n${fence}`, 'inside another fence': `Run\n${fence}sh\n${whole}\n${fence}`, 'inside a longer fence': `Run\n${fence}\`sh\n${fence}\n${whole}\n${fence}\``,
      'in the middle of a line': `Run ${whole}`, 'the lines around it': `${whole}\nCheck it like this\nbun test ./a.test.ts\nrm -r out\n${whole}` };
    writeFileSync(quoted, JSON.stringify(Object.entries({ ...starts, ...stops }).map(([id, goal]) => ({ id, goal, contract }))));
    const answered = Object.fromEntries((await command(quoted, 'other', '--dry-run')).said.map(([id, state]) => [id, state]));
    assert.deepEqual(answered, { ...Object.fromEntries(Object.keys(stops).map(id => [id, 'refused'])), ...Object.fromEntries(Object.keys(starts).map(id => [id, 'planned'])) });
    for (const [id, goal] of Object.entries(stops)) assert.match(judgeLaunch({ goal })?.why ?? '', /a check that the guard refuses/u, `${id}: refused for this reason and no other`);
    assert.ok(noted.includes(`> it tried and this failed: Bash ${ran}`) && starts.record.includes(`(pass) ${ran}`), 'the body still reads what was quoted');

    // A goal that only forbids a destructive check actually starts (reaches the brain) when launched without --dry-run.
    const forbiddenStart = join(root, 'forbidden-start.json');
    writeFileSync(forbiddenStart, JSON.stringify([{ id: 'forbidden-launch', goal: 'Do not run `bun test ./a.test.ts; rm -r out`. Run `bun test ./a.test.ts`.', contract }]));
    assert.equal((await command(forbiddenStart, 'other')).brain, true);

    // 2. Real git: the build has an older commit, does not have a newer one, and «unknown» is not «yes».
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'old'); const old = git('rev-parse', 'HEAD');
    git('commit', '-q', '--allow-empty', '-m', 'new'); const newer = git('rev-parse', 'HEAD');
    const run = (a: readonly string[]) => spawnSync('git', [...a], { cwd: repo, stdio: 'ignore' });
    assert.deepEqual([buildHas(old, newer, run), buildHas(newer, old, run), buildHas('e'.repeat(40), newer, run), buildHas(old, '', run), buildHas('--all', newer, run)], [true, false, null, null, null]);

    // 3. The batch run: a cell somebody works, and a host without room. No body starts.
    let bodies = 0;
    const fleet = { spawn: async () => { bodies += 1; return { ok: false, refused: 'captured', selection: null }; }, collect: async () => ({ refused: 'captured' }), stop: async () => ({ ok: false, refused: 'captured' }) } as unknown as RunFleetBatchInput['fleet'];
    const { slotWait: _wait, ...policy } = loadFleetBatchPolicy();
    const batch = (load1: number) => runFleetBatch({ goals: [{ id: 'g', goal: 'Work', cellId: 'CELL-A' }], kind: 'child-harness', fleet, policy, hqHost: null,
      host: { hostname: 'pad-1', totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1 },
      cellDoor: { claim: () => ({ ok: false, detail: 'held by batch-7' }), bind: () => {}, release: () => {} } as unknown as RunFleetBatchInput['cellDoor'] });
    const taken = (await batch(0)).envelopes[0]!, full = (await batch(64)).envelopes[0]!;
    assert.deepEqual([taken.state, taken.refusal, taken.summary, full.state, full.refusal, bodies], ['refused', 'already-running', 'cell CELL-A not claimed: held by batch-7', 'refused', 'no-slot', 0]);

    // 4. The conductor: a host with free slots and an old build gives the goal back untouched. A repair is offered to another host as well.
    const dir = join(root, 'conductor'); mkdirSync(dir);
    const goal = (id: string, batchId: string) => ({ id, title: id, version: '0.0.0', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', attempts: 1, at: START, triedHosts: ['pad-1'], goal: 'Work', batch: batchId });
    const row = (id: string, g: string) => ({ id, host: 'pad-1', goals: [g], at: START, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local' });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { a: goal('a', 'b1'), c: goal('c', 'b2'), d: goal('d', 'b3'), e: goal('e', 'b3') },
      batches: { b1: row('b1', 'a'), b2: row('b2', 'c'), b3: { ...row('b3', 'd'), goals: ['d', 'e'] } } }));
    const reply = (id: string, state: string, more: object) => JSON.stringify({ plan: { slots: { slots: 4 } }, envelopes: [{ id, state, summary: 'the installed build does not have 0123456789ab', ...more }] });
    const replies: Record<string, string> = { b1: reply('a', 'refused', { refusal: 'old-build' }), b2: reply('c', 'failed', {}),
      b3: reply('d', 'refused', { refusal: 'old-build' }) };   // e has no answer: it may be running
    await nodeHarvest({ dir, now: new Date('2026-12-23T00:10:00.000Z'), runId: 'sim', policy: loadFleetConductorPolicy(), ports: { mail: () => true, readBatch: (_h: string, id: string) => replies[id]! } as unknown as ConductorPorts });
    const l = readLedger({ dir });
    assert.deepEqual([l.goals.a!.status, l.goals.a!.why, l.batches.b1!.state, l.batches.b2!.state], ['verified', 'infra on pad-1: old build — placed again (attempt not counted)', 'refused', 'harvested']);
    assert.notEqual(l.goals.c!.why, l.goals.a!.why);
    assert.ok(!l.goals.e!.why.includes('placed again'), l.goals.e!.why);
    assert.equal(l.batches.b3!.state, 'harvested');
    assert.deepEqual([l.goals.d!.status, l.goals.d!.why, l.goals.d!.attempts], ['verified', 'infra on pad-1: old build — placed again (attempt not counted)', 1]);
    // The same for an account this host may not use.
    replies.b4 = reply('f', 'refused', { refusal: 'no-account' });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { f: goal('f', 'b4') }, batches: { b4: row('b4', 'f') } }));
    await nodeHarvest({ dir, now: new Date('2026-12-23T00:10:00.000Z'), runId: 'sim', policy: loadFleetConductorPolicy(), ports: { mail: () => true, readBatch: (_h: string, id: string) => replies[id]! } as unknown as ConductorPorts });
    const f = readLedger({ dir }).goals.f!;
    assert.deepEqual([f.status, f.why, f.attempts], ['verified', 'infra on pad-1: no account — placed again (attempt not counted)', l.goals.a!.attempts]);
    // One goal of a batch has no account here, one is already running, one ran and failed: only the first goes to another host.
    replies.b5 = JSON.stringify({ plan: { slots: { slots: 4 } }, envelopes: [{ id: 'h', state: 'refused', refusal: 'no-account', summary: 'no account' }, { id: 'i', state: 'refused', refusal: 'already-running', summary: 'cell held' }, { id: 'j', state: 'failed', summary: 'red' }] });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { h: goal('h', 'b5'), i: goal('i', 'b5'), j: goal('j', 'b5') }, batches: { b5: { ...row('b5', 'h'), goals: ['h', 'i', 'j'] } } }));
    await nodeHarvest({ dir, now: new Date('2026-12-23T00:20:00.000Z'), runId: 'sim', policy: loadFleetConductorPolicy(), ports: { mail: () => true, readBatch: (_h: string, id: string) => replies[id]! } as unknown as ConductorPorts });
    const m = readLedger({ dir }).goals;
    assert.deepEqual([m.h!.status, m.h!.why, m.h!.attempts], ['verified', 'infra on pad-1: no account — placed again (attempt not counted)', 1]);
    assert.ok(![m.i!, m.j!].some(g => g.status === 'verified' || g.why.includes('placed again')), JSON.stringify([m.i, m.j]));
    const attempt = (refusal: string) => repairAttemptOf('fc-202612230900-1', reply('r', 'refused', { refusal })).roomRefused ?? false;
    assert.deepEqual([attempt('old-build'), attempt('no-account'), attempt('no-slot'), attempt('no-input'), attempt('already-running')], [true, true, true, false, false]);
    return { ok: true };
  },
}];
