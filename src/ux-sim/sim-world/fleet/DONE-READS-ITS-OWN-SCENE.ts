// DONE-READS-ITS-OWN-SCENE. 12-30: MY-OWN-SCRIPT-AS-AN-ACTION ended as done while its own scene said «Execution remains unimplemented», and about ninety
// more of three days did. Real: the ship ticket, HQ's fetch and push between git repositories, the text of the pull request, the ledger write and the
// harvest that writes a rest or one question into the first cell. Synthetic: the bodies' commits, the ssh hop, GitHub's answer and the board.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy, readLedger, runConductorNode, sendShipHere, takeShipTickets, writeShipResult, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
interface Body { readonly reason?: string; readonly expect?: string; readonly raw?: string; readonly kind?: string; readonly rest?: string; readonly asked?: true }
const BODIES: Record<string, Body> = {
  'KEEPS-A-PART': { reason: 'Partial evidence: the list opens; the button remains unimplemented.' },
  'KEEPS-IT-WHOLE': { reason: 'The table displays not measured when a result is missing, and a partial answer is refused.' },
  'HAS-NO-SCENE': {},
  'HAS-A-BROKEN-FILE': { raw: '{ "schema": 1, "entries": { "fleet/HAS-A-BROKEN-FILE": ' },
  'WRITES-A-RED-SCENE': { reason: 'The product does not do this today.', expect: 'red', kind: 'sim-scene' },
  'REPAIRS-A-SCENE': { kind: 'sim-scene' },
  'KEEPS-A-RED-SCENE': { reason: 'The button opens the page.', expect: 'red' },
  'NAMES-ITS-REST': { reason: 'Partial: the list opens.', rest: 'REST: BUTTON — C1: the button opens the page (not-done: no time)' },
  'ASKED-BY-HAND': { reason: 'Partial coverage: the list opens.', asked: true },
  'FIRST-CELL-REST-OPEN': { reason: 'Partial: the list opens.' },
};
const WANT: Record<string, unknown> = {
  'KEEPS-A-PART': { said: 'part', quoted: true, noted: ['KEEPS-A-PART'], question: false },
  'KEEPS-IT-WHOLE': { said: 'nothing', quoted: false, noted: [], question: false },
  'HAS-NO-SCENE': { said: 'not known', quoted: false, noted: ['HAS-NO-SCENE'], question: false },
  'HAS-A-BROKEN-FILE': { said: 'not known', quoted: false, noted: ['HAS-A-BROKEN-FILE'], question: false },
  'WRITES-A-RED-SCENE': { said: 'nothing', quoted: false, noted: [], question: false },
  'REPAIRS-A-SCENE': { said: 'nothing', quoted: false, noted: [], question: false },
  'KEEPS-A-RED-SCENE': { said: 'part', quoted: false, noted: ['KEEPS-A-RED-SCENE'], question: false },
  'NAMES-ITS-REST': { said: 'part', quoted: false, noted: ['NAMES-ITS-REST'], question: false },
  'ASKED-BY-HAND': { said: 'part', quoted: true, noted: [], question: false, letter: true },
  'FIRST-CELL-REST-OPEN': { said: 'part', quoted: true, noted: ['FIRST-CELL', 'FIRST-CELL-REST-OPEN'], question: true },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DONE-READS-ITS-OWN-SCENE', title: 'A goal whose own scene says «partial» leaves it open in its cell when its pull request opens, and a rest of a rest asks a person',
  async run(ctx) {
    const root = ctx.universeRoot, origin = join(root, 'origin.git'), hq = join(root, 'hq'), host = join(root, 'host'), hop = join(root, 'hop'), dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true }); git(root, 'init', '-q', '--bare', '-b', 'main', origin); git(root, 'clone', '-q', origin, host); git(host, 'checkout', '-q', '-B', 'main');
    const put = (file: string, text: string) => { mkdirSync(dirname(join(host, file)), { recursive: true }); writeFileSync(join(host, file), text); git(host, 'add', '-A'); };
    put('src/ux-sim/worlds/expect/fleet/OLD.json', JSON.stringify({ schema: 1, entries: { 'fleet/OLD': { expect: 'green', reason: 'Partial: an older cell.' } } })); git(host, 'commit', '-qm', 'base'); git(host, 'push', '-q', 'origin', 'main'); git(root, 'clone', '-q', origin, hq);
    writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
    const base = loadFleetConductorPolicy(undefined, root), policy = { ...base, placement: { ...base.placement, remoteRepo: host }, ship: { ...base.ship, cwd: hq, gitSsh: hop } }, at = new Date('2026-12-30T06:00:00Z');
    const opened: string[] = [], made: { cell: string; line: string }[] = [], letters: string[] = [], board = new Map([...Object.keys(BODIES), 'FIRST-CELL'].map(id => [id, 'yellow']));
    const gh = (args: readonly string[]) => {
      if (args[1] === 'create') opened.push(args[args.indexOf('--body') + 1]!);
      return { ok: true, status: 0, stdout: Buffer.from(args[1] === 'create' ? `https://github.com/example/repo/pull/${opened.length + 6}` : '[]'), stderr: Buffer.from('') };
    };
    const ports = { boards: () => ['9.9.9'], boardList: () => [], boardSet: () => true, throughput: () => ({ lands: 9, target: 30 }), hosts: () => ['one'], preemptible: () => true, brain: async () => null, accountPin: () => ({ account: null, why: 'sim' }),
      launch: () => ({ ok: true, detail: 'sim' }), pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => ({ state: 'running' }), mail: (_k: string, _f: string, _t: string, text: string) => { letters.push(text); return true; }, prView: () => null, prReady: () => false, crossStatus: () => board, mainSubjectsRead: () => [], mainScenes: () => new Map(),
      cellAdd: (c: { id: string }) => { throw new Error(`a cell of its own: ${c.id}`); }, pieceNote: (fits: (c: { id: string }) => boolean, line: string) => { const cell = [...board.keys()].find(id => fits({ id })) ?? null; if (cell && !made.some(m => m.cell === cell && m.line === line)) made.push({ cell, line }); return cell; }, readBatch: () => null,
      shipToHq: (input: Parameters<NonNullable<ConductorPorts['shipToHq']>>[0]) => liveShipToHq(input, policy, hq, gh as never) } as unknown as ConductorPorts;
    const deps: ConductorDeps = { dir, now: at, policy, ports, runId: 'sim' }, goals: Record<string, unknown> = {};
    for (const [id, b] of Object.entries(BODIES)) {
      git(host, 'checkout', '-q', '-B', `capsule/${id}`, 'main'); put(`src/kit/${id.toLowerCase()}.ts`, `export const id = '${id}';\n`);
      if (b.raw || b.reason) put(`src/ux-sim/worlds/expect/fleet/${id}.json`, b.raw ?? JSON.stringify({ schema: 1, entries: { [`fleet/${id}`]: { expect: b.expect ?? 'green', greenSince: id, reason: b.reason } } }));
      git(host, 'commit', '-qm', id);
      goals[id] = { id, version: '9.9.9', kind: b.kind ?? 'implement', world: 'fleet', priority: 'P1', title: `Make ${id}`, done: 'the list opens and the button works', route: 'goal', why: '', status: 'ship', attempts: 0, at: at.toISOString(), triedHosts: [], goal: `# Make ${id}\n\nDo it.`, ...(b.asked ? {} : { contract: simCellContract(id) }), host: 'one',
        summary: 'the body ended', ...(b.rest ? { rest: b.rest } : {}), ship: { host: 'one', branch: `capsule/${id}`, tries: 0 } };
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
    const texts: Record<string, string> = {}, wrong: string[] = [];
    for (const job of await takeShipTickets(deps)) { const n = opened.length, sent = await sendShipHere(deps, job); if (!sent.ok) wrong.push(`${job.goalId}: ${sent.detail}`); await writeShipResult(deps, job, sent); texts[job.goalId] = opened.slice(n).join('\n'); }
    for (let round = 0; round < 3; round++) await runConductorNode('harvest', deps);   // a later round adds nothing
    const ended = readLedger(deps).goals;
    for (const id of Object.keys(BODIES)) {
      const text = texts[id] ?? '', noted = made.filter(m => m.line.includes(` after ${id}`));
      const got = { said: text.includes('part — not all conditions are proven') ? 'part' : text.includes('not known — ') ? 'not known' : text ? 'nothing' : 'no pull request', quoted: text.includes(`says «${BODIES[id]!.reason}»`), noted: noted.map(m => m.cell), question: noted.some(m => m.line.startsWith('Question after ')), ...(letters.some(x => x.includes(`${id}: remaining pieces`) && x.includes(BODIES[id]!.reason!)) ? { letter: true } : {}) };
      if (JSON.stringify(got) !== JSON.stringify(WANT[id])) wrong.push(`${id}: ${JSON.stringify(got)}, expected ${JSON.stringify(WANT[id])}`);
      if (ended[id]?.status !== 'done') wrong.push(`${id} is ${ended[id]?.status}`);
      ctx.recorder.event('done-reads', { id, ...got });
    }
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"ship-part-by-its-scene"')).length;
    if (events !== 6) wrong.push(`${events} events name a rest by the scene, expected 6`);
    if (made.length !== 7) wrong.push(`${made.length} lines were written, expected 7: ${made.map(m => `${m.cell}: ${m.line}`).join(', ')}`);
    return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
  },
}];
