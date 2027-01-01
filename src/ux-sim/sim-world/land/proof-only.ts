import assert from 'node:assert/strict';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { proofFacts } from '../../../land-graph/train/proof-facts.js';
import { Command } from 'commander';
import { registerLandTrainCommand } from '../../../cli/land-train-cli.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { systemDoor, systemTakes, trainPolicyReader, resolveCars } from '../../../land-graph/train/live.js';
import { droppedHeadOf, parseQueueDrops, queueDropFile, queueDropReader, dropQueueLine } from '../../../land-graph/train/queue-drop.js';
import { regateRepairs } from '../../../land-graph/train/regate-repair.js';
import { fileQueueStore, landTrainQueuePath } from '../../../land-graph/train/queue.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { world, serve } from './canary-doors.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
const config = policy.proofOnly!;
/** The door ships closed (0); a scene about an open door opens it as an operator does. */
const open = (stateRoot: string): void => { const store = OpsValueStore.open(stateRoot)!; try { store.set('land-train.yaml#proof_only.on', 1, 'OP', 'sim', null, new Date().toISOString()); } finally { store.close(); } };
const facts: ProofFacts = { ...config, kinds: policy.systemLands!.kinds, body: '', names: ['CODE-CELL'], cells: [{ id: 'CODE-CELL', kind: 'code', owner: 'TC' }] };
const files = [{ path: 'src/ux-sim/sim-world/mail/scene.ts', removed: '0' }, { path: 'src/ux-sim/worlds/packs/mail/scene.yaml', removed: '0' }];
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'PROOF-ONLY-IS-NOT-DONE', title: 'A scene does not implement a code cell', async run(ctx) {
    const pr = 55840, handPr = 55841, w = await world(ctx.universeRoot, '100', { [pr]: 'src/ux-sim/sim-world/mail/synthetic.ts', [handPr]: 'src/ux-sim/worlds/packs/mail/synthetic.yaml' });
    const { stateRoot, repo } = w.paths, version = '0.4.5', cell = 'PROOF-CODE-CELL', head = w.heads.get(pr)!;
    const source = join(import.meta.dir, '../../..');
    const script = `import { setElanousConfigDir } from ${JSON.stringify(join(source, 'elanous-config-dir.ts'))}; import { addItem } from ${JSON.stringify(join(source, 'release-loop/checklist.ts'))}; setElanousConfigDir(${JSON.stringify(stateRoot)}); addItem(${JSON.stringify(version)}, { id: ${JSON.stringify(cell)}, title: 'Synthetic code cell', owner: 'TC' });`;
    const setup = Bun.spawnSync([process.execPath, '-e', script], { env: process.env });
    if (setup.exitCode !== 0) return simWorldFailure(setup.stderr.toString());
    const slug = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(repo)?.[1] ?? null, snap = snapshotPath(stateRoot, { slug, cwd: repo });
    mkdirSync(dirname(snap), { recursive: true });
    writeFileSync(snap, JSON.stringify({ v: 1, fetchedAt: Date.now(), prs: [{ number: pr, headRefOid: head, headRefName: 'fleet/synthetic', title: cell, body: `칸: ${cell}`, files: [] }, { number: handPr, headRefOid: w.heads.get(handPr), headRefName: 'op/synthetic', title: cell, body: `칸: ${cell}`, files: [] }] }));
    open(stateRoot);
    const paths = { ...w.paths, release: () => version }, current = trainPolicyReader(stateRoot)(), door = systemDoor(paths, { pr, head }, current);
    const reason = systemTakes(paths, pr, head), handReason = systemTakes(paths, handPr, w.heads.get(handPr)!), rows: Record<string, unknown>[] = []; let merges = 0;
    const output: string[] = [], cli = new Command('land');
    registerLandTrainCommand(cli, { paths: () => paths, print: line => output.push(line) });
    await cli.parseAsync(['train', 'takes', `${pr}@${head.slice(0, 12)}`], { from: 'user' });
    // The maker hears of it at the first question and not again; the running train hands it on.
    await cli.parseAsync(['train', 'takes', `${pr}@${head.slice(0, 12)}`], { from: 'user' });
    const told = landTrainQueuePath(stateRoot), toldRows = readFileSync(queueDropFile(told), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(toldRows.map(r => [r.pr, r.head, r.by, r.why]), [[pr, head, 'TRAIN', reason]], 'one row for the head');
    const letters: string[] = [];
    await regateRepairs(stateRoot, told, fileQueueStore(told), () => {}, Date.now, { owner: () => 'TC', send: async (owner, rs) => { letters.push(`${owner} #${rs[0]!.pr} ${rs[0]!.cls}`); } }).flush();
    assert.deepEqual(letters, [`TC #${pr} ${reason}`], 'the maker is told once');
    const result = await landOwned({ systemSharePct: () => 0, proofOnly: () => systemDoor(paths, { pr, head }, current).proof, ledger: row => rows.push(row), land: async () => { merges++; return { landed: true, detail: 'merged' }; } },
      { pr, head, files: files.map(f => f.path), changedLines: 1, priorRefusals: 0, receipt: 'sim' } as never, { main: head, commit: head, checks: 'sim' } as never);
    const resolved = await resolveCars([pr], paths, w.deps);
    const qfile = join(stateRoot, 'proof.queue'), q = fileQueueStore(qfile); writeFileSync(qfile, `${pr}|head=${head}\n`);
    const notices: string[] = [], repair = resolved.skipped[0]?.repair; let attempts = 0;
    const handoff = regateRepairs(stateRoot, qfile, q, row => rows.push(row), Date.now, { owner: () => 'TC', send: async (_owner, rs) => { if (++attempts === 1) throw Error('temporary notice failure'); notices.push(rs[0]!.cls); } });
    const drop = repair && await handoff.drop(repair);
    await handoff.flush();
    await handoff.flush();
    const drops = drop ? parseQueueDrops(readFileSync(queueDropFile(qfile), 'utf8'), { seatState: stateRoot, repo }) : new Map();
    const other = systemDoor(paths, { pr: 50506, head: w.heads.get(50506)! }, current).proof;
    const saved = readFileSync(snap, 'utf8'), declared = JSON.parse(saved);
    declared.prs[0].body += '\nChanges: tests only — a regression scene'; writeFileSync(snap, JSON.stringify(declared));
    const saidSo = systemDoor(paths, { pr, head }, current).proof;
    writeFileSync(snap, saved);
    w.setNow('proof_only.on', 0); const disabled = systemDoor(paths, { pr, head }, trainPolicyReader(stateRoot)()).proof;
    w.setNow('proof_only.on', 1);
    writeFileSync(snap, '{');
    const unlisted = systemDoor(paths, { pr, head }, current).proof;
    const crashWorld = await world(ctx.universeRoot);
    const first = await serve(crashWorld, [50504, 50505], { dies: 'after' });
    const recovered = await serve(crashWorld, [], { again: true });
    assert.equal(recovered.merged, '50504,50505', JSON.stringify({ first, recovered }));
    return attempts === 2 && rows.some(r => r.event === 'train.repair-pending') && notices[0] === reason && rows.some(r => r.event === 'train.proof-noticed' && r.reason === reason) && !disabled && !saidSo && !unlisted && output[0] === `${pr} hold ${reason}` && handReason === reason && reason.includes(cell) && door.proof?.owner === 'TC' && !!drop && !q.read().some(line => line.pr === pr) && droppedHeadOf(drops, pr, head) && !droppedHeadOf(drops, pr, 'a'.repeat(40)) && !other && reason === door.proof?.reason && !result.landed && result.detail === reason && merges === 0 && rows.some(r => r.event === 'train.proof-only' && r.reason === reason) && resolved.skipped.some(s => s.repair?.cls === reason)
      ? { ok: true } : simWorldFailure(JSON.stringify({ proof: door.proof, reason, handReason, output, result, merges, rows, skipped: resolved.skipped, drop, notices, other, saidSo, disabled, unlisted }));
  } },
  { id: 'PROOF-ONLY-COMES-BACK', title: 'The same head returns when the door opens', async run(ctx) {
    for (const mode of ['body', 'switch', 'unread'] as const) {
      const pr = 55802, w = await world(ctx.universeRoot, '100', { [pr]: 'src/ux-sim/sim-world/mail/again.ts' });
      const { stateRoot, repo } = w.paths, head = w.heads.get(pr)!, cell = 'PROOF-AGAIN', version = '0.4.5';
      const source = join(import.meta.dir, '../../..');
      const script = `import { setElanousConfigDir } from ${JSON.stringify(join(source, 'elanous-config-dir.ts'))}; import { addItem } from ${JSON.stringify(join(source, 'release-loop/checklist.ts'))}; setElanousConfigDir(${JSON.stringify(stateRoot)}); addItem(${JSON.stringify(version)}, { id: ${JSON.stringify(cell)}, title: 'Code cell', owner: 'TC' });`;
      assert.equal(Bun.spawnSync([process.execPath, '-e', script], { env: process.env }).exitCode, 0);
      open(stateRoot);
      const slug = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(repo)?.[1] ?? null, snap = snapshotPath(stateRoot, { slug, cwd: repo });
      mkdirSync(dirname(snap), { recursive: true });
      const record: Record<string, unknown> = { number: pr, headRefOid: head, title: cell, body: `칸: ${cell}`, files: [] };
      const save = () => writeFileSync(snap, JSON.stringify({ v: 1, fetchedAt: Date.now(), prs: [record] })); save();
      const file = join(stateRoot, 'again.queue'), queue = fileQueueStore(file); writeFileSync(file, `${pr}|head=${head}\n`);
      const reason = systemDoor(w.paths, { pr, head }, trainPolicyReader(stateRoot)()).proof?.reason; assert.ok(reason);
      assert.ok(dropQueueLine(queue, queueDropFile(file), { pr, head, by: 'TRAIN', why: reason }));
      const original = readFileSync(queueDropFile(file), 'utf8');
      const dropped = queueDropReader(queueDropFile(file), { stateRoot, repo });
      assert.ok(droppedHeadOf(dropped(), pr, head));
      const info = () => ({ head, state: 'OPEN', draft: false, roundCap: false });
      const intake = createGreenIntake({ queue, dir: join(stateRoot, 'green'), ledgerFile: w.paths.ledgerFile, ledger: () => {}, facts: async () => new Map([[pr, info()]]), readCurrent: info, dropped }, { cap: 10, windowMs: 3600000, tickMs: 0 });
      await intake.sweep(new Set(), new Map()); assert.equal(queue.read().length, 0);
      if (mode === 'body') record.body = `${record.body}\nChanges: tests only — covers the regression`;
      if (mode === 'unread') delete record.body;
      if (mode === 'switch') w.setNow('proof_only.on', 0);
      save();
      assert.equal(droppedHeadOf(dropped(), pr, head), false);
      await intake.sweep(new Set(), new Map()); assert.ok(queue.read().some(line => line.pr === pr));
      let landed = 0;
      const result = await landOwned({ ledger: () => {}, proofOnly: () => systemDoor(w.paths, { pr, head }, trainPolicyReader(stateRoot)()).proof, land: async () => { landed++; return { landed: true, detail: 'merged' }; } }, { pr, head } as never, { checks: 'sim' } as never);
      assert.equal(result.landed, true); assert.equal(landed, 1); assert.equal(readFileSync(queueDropFile(file), 'utf8'), original);
      const served = await serve(w, [pr], { asks: true }); assert.equal(served.merged, String(pr), JSON.stringify(served.events));
    }
    return { ok: true };
  } },
  { id: 'PROOF-ONLY-MANY-LINES', title: 'Many lines set aside are read again without a file of any of them', async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'many'), repo = join(ctx.universeRoot, 'no-repository'), version = '0.4.5'; mkdirSync(stateRoot, { recursive: true });
    const count = 130, numbers = Array.from({ length: count }, (_, i) => 57000 + i), headOf = (pr: number) => pr.toString(16).padStart(40, 'a');
    const source = join(import.meta.dir, '../../..');
    const script = `import { setElanousConfigDir } from ${JSON.stringify(join(source, 'elanous-config-dir.ts'))}; import { addItem } from ${JSON.stringify(join(source, 'release-loop/checklist.ts'))}; setElanousConfigDir(${JSON.stringify(stateRoot)}); for (const pr of ${JSON.stringify(numbers)}) addItem(${JSON.stringify(version)}, { id: 'PROOF-MANY-' + pr, title: 'Repair ' + pr, owner: 'TC' });`;
    const made = Bun.spawnSync([process.execPath, '-e', script], { env: process.env }); assert.equal(made.exitCode, 0, made.stderr.toString().slice(-600));
    const snap = snapshotPath(stateRoot, { slug: null, cwd: repo }); mkdirSync(dirname(snap), { recursive: true });
    const prs = numbers.map(pr => ({ number: pr, headRefOid: headOf(pr), title: `PROOF-MANY-${pr}`, body: '', files: [] as string[] }));
    const save = () => writeFileSync(snap, JSON.stringify({ v: 1, fetchedAt: Date.now(), prs })); save();
    const file = join(stateRoot, 'many.queue'); writeFileSync(file, '');
    writeFileSync(queueDropFile(file), numbers.map(pr => JSON.stringify({ pr, head: headOf(pr), at: Date.now(), by: 'TRAIN', why: `proof only: PROOF-MANY-${pr} asks for a repair` })).join('\n') + '\n');
    open(stateRoot);
    const dropped = queueDropReader(queueDropFile(file), { stateRoot, repo });
    const first = performance.now(); assert.equal(dropped().size, count);
    const again = performance.now(); assert.equal(dropped().size, count); const ended = performance.now();
    prs[0]!.body = 'Changes: tests only — covers the regression'; save();
    const left = dropped(); assert.equal(left.size, count - 1); assert.equal(left.has(numbers[0]!), false);
    ctx.recorder.event('proof-only.read', { lines: count, firstMs: Math.round(again - first), againMs: Math.round(ended - again) });
    return { ok: true };
  } },
  { id: 'PROOF-ONLY-ONE-LETTER', title: 'Returns are grouped by owner and fleet repairs are submitted', async run(ctx) {
    const root = join(ctx.universeRoot, 'letters'), file = join(root, 'queue'); mkdirSync(root, { recursive: true }); writeFileSync(file, '');
    const queue = fileQueueStore(file), head = 'a'.repeat(40), events: Record<string, unknown>[] = [], letters: { owner: string; prs: number[] }[] = [];
    const conductor = join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'); mkdirSync(dirname(conductor), { recursive: true });
    writeFileSync(conductor, JSON.stringify({ goals: { a: { pr: 6, ship: { branch: 'fleet/a' } }, b: { pr: 7, ship: { branch: 'fleet/b' } } }, pregates: { a: { pr: 6, head }, b: { pr: 7, head } } }));
    let time = 10000000, fail = false, ownerPolicy: (pr: number) => string = pr => pr <= 3 ? 'TC' : 'OP';
    const port = regateRepairs(root, file, queue, e => events.push(e), () => time, { owner: r => ownerPolicy(r.pr), async send(owner, rows) { if (fail) throw Error('offline'); letters.push({ owner, prs: rows.map(r => r.pr).sort() }); } });
    for (let pr = 1; pr <= 7; pr++) assert.ok(await port.drop({ pr, head, cls: `proof only: CELL-${pr} needs repair`, core: [`reason ${pr}`] }));
    ownerPolicy = () => 'CHANGED'; await port.flush();
    assert.deepEqual(letters.sort((a, b) => a.owner.localeCompare(b.owner)), [{ owner: 'OP', prs: [4, 5] }, { owner: 'TC', prs: [1, 2, 3] }]);
    assert.equal(events.filter(e => e.event === 'train.repair-goal' || (e.event === 'train.repair-pending' && e.pr)).length, 2);
    ownerPolicy = () => 'TC'; assert.ok(await port.drop({ pr: 8, head, cls: 'proof only: CELL-8 needs repair', core: ['reason 8'] }));
    await port.flush(); assert.equal(letters.length, 2);
    time += 3600001; fail = true; await port.flush(); assert.equal(letters.length, 2);
    fail = false; await port.flush(); await port.flush(); assert.equal(letters.length, 3); assert.deepEqual(letters[2], { owner: 'TC', prs: [8] });
    return { ok: true };
  } },
  { id: 'PROOF-ONLY-SAYS-SO', title: 'An explanation or main repair is allowed', async run() {
    const a = proofOnly(files, { ...facts, body: 'Changes: tests only — a regression scene' });
    const b = proofOnly(files, { ...facts, names: ['MAIN-RED-EXAMPLE'] });
    return !a && !b ? { ok: true } : simWorldFailure(JSON.stringify({ a, b }));
  } },
  { id: 'PROOF-ONLY-UNREAD', title: 'What is not known stops nobody', async run() {
    assert.equal(proofFacts('/missing', 'a'.repeat(40), { number: 1, headRefOid: 'a'.repeat(40), title: 'CODE-1', files: [] }, facts), null);
    assert.ok(proofFacts('/missing', 'a'.repeat(40), { number: 1, headRefOid: 'a'.repeat(40), title: 'CODE-1', body: '', files: [] }, facts));
    const results = [proofOnly([], facts), proofOnly(files, { ...facts, cells: [] }), proofOnly(files, { ...facts, names: [], cells: [] })];
    return results.every(r => r === null) ? { ok: true } : simWorldFailure(JSON.stringify(results));
  } },
];
