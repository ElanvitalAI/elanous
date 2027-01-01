import { strict as assert } from 'node:assert';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultLandDeps, spawnLand, triageEffects, triageRunOnce } from '../../../cli/land-graph-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { liveJobPorts } from '../../../kit/pr-triage/node.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { landingOwner } from '../../../org/land-authority.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { parseFleetFacts, parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import { readRepairRows } from '../../../kit/smart-merge/repair-lane.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

const cliEntry = resolve(import.meta.dir, '../../../../bin/elanous.mjs');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-TRIAGE-REPAIR-MERGE-DOORS-RESTORE',
  title: 'Standing triage runs merge, gate, repair and evidence-close doors with protections',
  async run(ctx) {
    const root = ctx.universeRoot, home = join(root, 'land-graph');
    mkdirSync(home, { recursive: true });
    const now = new Date('2026-12-20T00:00:00Z');
    const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const head = (n: number) => n.toString(16).padStart(40, 'a');
    const branch = (n: number) => fleet.agentBranchPrefixes[0] + 'change-' + n;
    let prs: PrInfo[] = [1, 2, 3, 4, 5, 6].map(number => ({
      number, head: head(number), base: 'main', draft: false, state: 'OPEN', title: 'Change ' + number,
      files: ['src/change-' + number + '.ts'], headRef: branch(number), author: fleet.agentAuthors[0]!,
      labels: number === 6 ? ['missing-test'] : [], crossRepo: number === 6,
    }));
    const times = new Map(prs.map(p => [p.head, now.getTime() - (p.number === 4 ? 0 : 24 * 3_600_000)]));
    const signals = ['stale-head', 'ratchet-preflight', 'stale-head', 'stale-head', 'merge-conflict'];
    writeFileSync(join(home, 'ledger.jsonl'), signals.map((cls, i) => JSON.stringify({
      pr: i + 1, head: head(i + 1), cls, mode: 'live', at: now.toISOString(), event: 'refused', why: 'fixture',
    })).join('\n') + '\n');
    const facts = parseFleetFacts([3, 4].map(n => ['F', n, head(n), head(0), 1, '-', 0, 1, 0].join('\t')).join('\n'));
    const calls: string[][] = [], closed: number[] = [];
    let retry = false;
    const tick = () => triageRunOnce({ stateRoot: root, listPrs: async () => prs, headTimes: () => times },
      livePrTriagePolicy()!, now, { enabled: true, force: true, started: Date.now() }, () => ({
        ready: () => assert.fail('Unexpected ready'), alive: () => false, incidents: () => ({ opened: [], open: 0 }),
        close(n, comment) {
          assert.match(comment, /already in main.*changes nothing/);
          closed.push(n);
          return { ok: true };
        },
      }), { board: [], queue: join(home, 'queue'), facts, decide: async () => assert.fail('Unexpected overlap'),
        jobPorts: {
          repairHosts: () => [],
          door(argv) {
            calls.push([...argv]);
            if (argv[1] === 'smart-merge') return { ok: true, stdout: JSON.stringify({ result: 'merged', newHead: head(9) }) };
            if (argv[1] === 'repair') return { ok: true, stdout: JSON.stringify({ pr: 2, head: head(2), result: 'repaired' }) };
            return { ok: retry, why: retry ? undefined : 'Gate unavailable', stdout: JSON.stringify({ key: 'job', kind: 'pregate-light', status: 'queued', params: { pr: '1', head: head(9) } }) };
          },
        },
      }, { seatRoot: root, cellOf: () => null });
    const first = await tick();
    ctx.recorder.event('triage.first', { ledger: first.r.ledger, closed, calls });
    assert.deepEqual(first.r.ledger.map(r => [r.cls, r.state]), [
      ['merge-regate', 'failed'], ['repair', 'launched'], ['absorbed-close', 'closed'],
      ['keep', 'kept'], ['hand-back', 'case'], ['keep', 'kept'],
    ]);
    prs = prs.filter(p => p.number !== 3);
    // The next snapshot has advanced to the pushed SHA. Only the failed post-merge gate may repeat.
    prs = prs.map(p => p.number === 1 ? { ...p, head: head(9) } : p);
    times.set(head(9), now.getTime());
    retry = true;
    assert.equal((await tick()).r.ledger[0]?.state, 'launched');
    assert.equal((await tick()).r.ledger[0]?.state, 'kept');
    assert.deepEqual(closed, [3]);
    assert.equal(calls.length, 4);
    const merge = calls.filter(c => c[1] === 'smart-merge');
    const repairs = calls.filter(c => c[1] === 'repair');
    const gates = calls.filter(c => c[0] === 'job');
    assert.equal(merge.length, 1);
    assert.equal(repairs.length, 1);
    assert.equal(gates.length, 2);
    assert.deepEqual(merge[0]!.slice(2, 7), ['1', '--head', head(1), '--branch', branch(1)]);
    assert.deepEqual(repairs[0]!.slice(2, 8), ['one', '2', '--head', head(2), '--branch', branch(2)]);
    for (const gate of gates) {
      assert(gate.includes('pregate-light') && gate.includes('pr=1') && gate.includes('head=' + head(9)));
    }
    assert.deepEqual(readRepairRows(root).map(r => [r.pr, r.head]), [[2, head(2)]]);

    // triage-run.ts pending.set and node.ts dispatch: exercise the real child CLI doors,
    // real scratch git remote and real gate-desk store, not canned door responses.
    const world = new GitWorld();
    try {
      const state = join(root, 'live-doors');
      mkdirSync(join(state, 'land-graph'), { recursive: true });
      writeFileSync(join(state, 'config.json'), JSON.stringify({ land: { graph: { repo: world.land } } }));
      const staleBranch = branch(21), repairBranch = branch(22);
      const staleHead = world.onBranch(staleBranch, { 'stale.txt': 'own\n' }, 'stale', 'main');
      const repairHead = world.onBranch(repairBranch, { 'repair.txt': 'own\n' }, 'repair', 'main');
      world.a(['push', '-q', 'origin', `${repairHead}:refs/pull/22/head`]);
      const main = world.onMain({ 'main.txt': 'main\n' });
      const livePrs: PrInfo[] = [staleHead, repairHead].map((h, i) => ({
        number: 21 + i, head: h, headRef: i ? repairBranch : staleBranch, base: 'main',
        draft: false, state: 'OPEN', title: `Change ${21 + i}`, files: [i ? 'repair.txt' : 'stale.txt'],
        author: fleet.agentAuthors[0]!, labels: [],
      }));
      writeFileSync(join(state, 'land-graph', 'ledger.jsonl'), livePrs.map((p, i) => JSON.stringify({
        pr: p.number, head: p.head, cls: i ? 'ratchet-preflight' : 'stale-head', mode: 'live',
        at: now.toISOString(), event: 'refused', why: 'fixture',
      })).join('\n') + '\n');
      const gh = join(state, 'gh');
      writeFileSync(gh, '#!/bin/sh\nexit 1\n');
      chmodSync(gh, 0o755);
      const realPorts = await liveJobPorts(async (cmd, args, options) => spawnLand(cmd,
        [cliEntry, '--config-dir', state, ...args.slice(args.indexOf('land') >= 0 ? args.indexOf('land') : args.indexOf('job'))],
        { ...options, cwd: world.land, env: { ...options.env, LAND_GRAPH_GH: gh, ELANOUS_TRACK: landingOwner(), ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: join(state, 'seat-state') } }), world.land);
      const live = await triageRunOnce({ stateRoot: state, listPrs: async () => livePrs,
        headTimes: () => new Map(livePrs.map(p => [p.head, now.getTime() - 24 * 3_600_000])) },
        livePrTriagePolicy()!, now, { enabled: true, force: true, started: Date.now() }, () => ({
          ready: () => assert.fail('Unexpected ready'), alive: () => false, incidents: () => ({ opened: [], open: 0 }),
          close: () => assert.fail('Unexpected close'),
        }), { board: [], queue: join(state, 'queue'), facts: new Map(), decide: async () => assert.fail('Unexpected overlap'),
          jobPorts: { ...realPorts, repairHosts: () => [] } }, { seatRoot: state, cellOf: () => null });
      ctx.recorder.event('triage.real-doors', { ledger: live.r.ledger });
      assert.deepEqual(live.r.ledger.map(r => [r.cls, r.state]), [['merge-regate', 'launched'], ['repair', 'launched']], JSON.stringify(live.r.ledger));
      const mergedHead = world.remoteHead(staleBranch);
      assert.notEqual(mergedHead, staleHead);
      assert.equal(world.l(['merge-base', '--is-ancestor', main, mergedHead]), '');
      const gates = fileDeskStore(deskRoot(state)).list();
      assert(gates.some(j => j.kind === 'pregate-light' && j.params.pr === '21' && j.params.head === mergedHead));
      const repairedHead = world.remoteHead(repairBranch);
      assert.notEqual(repairedHead, repairHead);
      assert.equal(world.l(['merge-base', '--is-ancestor', main, repairedHead]), '');
      assert.deepEqual(readRepairRows(state).map(r => [r.pr, r.head, r.result, r.newHead]), [[22, repairHead, 'repaired', repairedHead]]);
    } finally { world.dispose(); }

    // triage-run.ts absorbed-close / stale-close and land-graph-cli.ts triageEffects.close:
    // the tick must reach the governed GitHub comment and close, not a scene close function.
    const closeRoot = join(root, 'close-doors'), closeHome = join(closeRoot, 'land-graph');
    mkdirSync(closeHome, { recursive: true });
    const gh = join(closeRoot, 'gh'), database = join(closeRoot, 'github.json');
    const closePrs: PrInfo[] = [31, 32, 33, 34, 35, 36, 37, 38].map(number => ({
      number, head: head(number), headRef: `hand-close-${number}`, base: 'main', draft: false, state: 'OPEN',
      title: `Close fixture ${number}`, body: '', files: [`src/fixture-${number}.ts`], author: fleet.agentAuthors[0]!,
      authorLogin: fleet.agentAuthors[0]!, labels: number === 34 ? ['hold:review'] : [],
      updatedAt: new Date(now.getTime() - ([33, 36].includes(number) ? 71 : 73) * 3_600_000).toISOString(),
    }));
    writeFileSync(database, JSON.stringify(Object.fromEntries(closePrs.map(p => [p.number, { state: 'open', head: p.head,
      branch: p.headRef, title: p.title, author: p.author, labels: p.labels, comments: [] }]))));
    writeFileSync(gh, `#!/usr/bin/env bun
const fs = require('node:fs'), file = ${JSON.stringify(database)}, db = JSON.parse(fs.readFileSync(file, 'utf8'));
const a = process.argv.slice(2), route = a.find(x => /^repos\\//.test(x)) || '';
const n = Number((/\\/(?:pulls|issues)\\/(\\d+)/.exec(route) || [])[1]), p = db[n];
if (/\\/pulls\\?/.test(route)) console.log('[]');
else if (a.includes('POST') && /\\/comments$/.test(route) && p) { p.comments.push(a.find(x => x.startsWith('body=')).slice(5)); fs.writeFileSync(file, JSON.stringify(db)); console.log('{}'); }
else if (a.includes('PATCH') && p && a.includes('state=closed')) { p.state = 'closed'; fs.writeFileSync(file, JSON.stringify(db)); console.log('{}'); }
else if (p && /\\/pulls\\/\\d+$/.test(route)) console.log(JSON.stringify({state:p.state,title:p.title,body:'',labels:p.labels.map(name => ({name})),user:{login:p.author,type:'User'},head:{sha:p.head,ref:p.branch,repo:{full_name:'test/repo'}},base:{ref:'main',repo:{full_name:'test/repo'}}}));
else process.exit(2);
`);
    chmodSync(gh, 0o755);
    writeFileSync(join(closeRoot, 'config.json'), JSON.stringify({ land: { graph: { repo: closeRoot } } }));
    const previousConfig = getElanousConfigDirOverride(), previousSource = getElanousConfigDirOverrideSource();
    const oldGh = process.env.LAND_GRAPH_GH, oldRepo = process.env.GH_REPO, oldSeat = process.env.ELANOUS_SEAT_STATE;
    setElanousConfigDir(closeRoot); process.env.LAND_GRAPH_GH = gh; process.env.GH_REPO = 'test/repo'; process.env.ELANOUS_SEAT_STATE = join(closeRoot, 'seat-state');
    try {
      const deps = defaultLandDeps({ stateRoot: closeRoot, listPrs: async () => closePrs,
        headTimes: () => new Map(closePrs.map(p => [p.head, now.getTime() - (p.number === 33 ? 71 : 73) * 3_600_000])) });
      const facts = parseFleetFacts(closePrs.map(p => ['F', p.number, p.head, head(0), 1, '-', 0, p.number === 31 ? 1 : 0, 0].join('\t')).join('\n'));
      const result = await triageRunOnce(deps, livePrTriagePolicy()!, now, { enabled: true, force: true, started: Date.now() },
        current => triageEffects(deps, current, now),
        { board: [], queue: join(closeRoot, 'queue'), facts, decide: async () => assert.fail('Unexpected delegation') },
        { seatRoot: closeRoot, cellOf: p => p.number === 31 ? null : p.number === 38 ? undefined : { id: `CELL-${p.number}`, status: p.number === 37 ? 'working' : 'green' },
          reviewFail: p => p.number === 35 });
      ctx.recorder.event('triage.close-doors', { ledger: result.r.ledger });
      const db = JSON.parse(readFileSync(database, 'utf8')) as Record<string, { state: string; comments: string[] }>;
      assert.equal(db['31']!.state, 'closed', JSON.stringify(result.r.ledger));
      assert.match(db['31']!.comments[0]!, /already in main.*changes nothing/);
      assert.equal(db['32']!.state, 'closed', JSON.stringify(result.r.ledger));
      assert.match(db['32']!.comments[0]!, /abandoned.*72h.*cell CELL-32 green/i);
      // triage-run.ts age > abandonedHours: 71h and each separate protection stay open.
      assert.deepEqual(result.r.ledger.filter(r => [31, 32, 33].includes(r.pr)).map(r => [r.pr, r.cls, r.state]),
        [[31, 'absorbed-close', 'closed'], [32, 'stale-close', 'closed'], [33, 'keep', 'kept']]);
      for (const n of [33, 34, 35, 36, 37, 38]) {
        assert.equal(db[String(n)]!.state, 'open', `protected #${n}: ${JSON.stringify(result.r.ledger)}`);
        assert.deepEqual(db[String(n)]!.comments, []);
      }
    } finally {
      if (previousConfig) setElanousConfigDir(previousConfig, previousSource); else resetElanousConfigDir();
      if (oldGh === undefined) delete process.env.LAND_GRAPH_GH; else process.env.LAND_GRAPH_GH = oldGh;
      if (oldRepo === undefined) delete process.env.GH_REPO; else process.env.GH_REPO = oldRepo;
      if (oldSeat === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = oldSeat;
    }
    return { ok: true };
  },
}];
