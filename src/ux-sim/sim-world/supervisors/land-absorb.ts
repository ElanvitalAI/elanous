// SIM-WORLD supervisors · TRAIN-MANAGER-ABSORBS-LAND-STEWARD (대표 12-01 05:2x «조직개편 마무리» · eln OP 11-30 21시 회고 «다음 정비» 2).
// The land steward is absorbed into the train manager: its land body (land-graph.tick ⊕ kpi-voice) runs from the train manager's
// land card (graphs/loop-agents/train-manager/land-graph) as TRAIN-MANAGER, and only the land-graph trigger fires it.
//   SUP-LAND-ABSORB-ONE-TICK   two wakes of the land body at the SAME instant (the land-graph trigger ⊕ a second door) → exactly one
//                              body tick decides (one ledger tick time · one fire stamp) · the other reports «locked» and writes nothing ·
//                              the KPI line speaks as the train manager on its channel · the shipped trigger dir has ONE firer of the
//                              land body and the train manager's own body has no land node.
//   SUP-LAND-TICK-RECORD       LAND-STEWARD-TICK-RECORD: while a tick is still in flight after its body (a slow cell sweep), the land
//                              graph's fire stamp (land-graph/fired.json · the rail canary's land-tick-age) and the body's lastTickAt
//                              already read the fire time · the canary pack reads fired.json, not the end-of-tick report.
//   SUP-LAND-ABSORB-ADDRESS    the old address LAND-STEWARD forwards to TRAIN-MANAGER (mail door ⊕ demoted-owner map) · the agent
//                              list (graphs/loop-agents/*/agent.yaml) has train-manager and no land-steward · the old dir carries
//                              the absorb record (RETIRED.yaml absorbed.into train-manager).
// Every expectation is an independent literal (rule 11); the seed only moves the world (PR numbers · past lands), never a verdict.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { appendLedger, readLedger, type LandDeps } from '../../../land-graph/land-graph.js';
import { landGraphAgentTick, type LandTickReport } from '../../../loop-agent/v3/land-graph-kind.js';
import { fileMemory, loadCards, STEWARD_ID, STEWARD_SEAT, STEWARD_SUPERVISOR } from '../../../land-steward/memory.js';
import { readMailAddressBook, BUILTIN_MAIL_ADDRESSES_FILE } from '../../../kit/mail-door/addresses.js';
import { DEMOTED_AGENT_OWNER_SEATS } from '../../../loop-agent/seats.js';
import { deps, hx, MIN, NOW, orgFile, type World } from '../graph/loop-agent-v3.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const NAMES = { id: STEWARD_ID, address: STEWARD_SEAT, l0Fallback: STEWARD_SUPERVISOR };
const NOW_ISO = new Date(NOW).toISOString();

/** Two open PRs with no receipt (nothing lands · both refused / waiting) · `past` lands in the last hour. */
function world(seed: number, past: number): World {
  const prs = [1, 2].map(i => 43000 + seed * 10 + i).map(n => ({ number: n, head: hx(n), base: 'main', draft: false, state: 'OPEN' as const, title: `pr ${n}`, author: 'UX',
    files: [`src/f${n}.ts`], headRef: `b${n}`, createdAt: new Date(NOW - 60 * MIN).toISOString() }));
  return { prs, receipts: new Map(), focused: new Map(), tsc: new Set(), pastLands: past };
}
const seedLedger = (root: string, w: World) => { for (let i = 0; i < w.pastLands; i++) appendLedger(root, { at: new Date(NOW - (5 + i * 4) * MIN).toISOString(), pr: 40000 + i, head: hx(40000 + i), mode: 'live', event: 'landed' }); };
/** A listPrs that yields once (setTimeout 0) — the first tick holds the lock across a real await, as GitHub reads do. */
const slowList = (d: LandDeps): LandDeps => ({ ...d, listPrs: async () => { await new Promise(r => setTimeout(r, 5)); return d.listPrs(); } });
const readJson = (p: string): Record<string, unknown> | null => { try { return JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>; } catch { return null; } };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-LAND-ABSORB-ONE-TICK',
    title: 'absorbed land steward: two land wakes at the same instant → one body tick (one ledger tick time · one fire stamp) · the other «locked» · KPI line as the train manager · one firer of the land body in the shipped triggers',
    async run(ctx) {
      const past = 2 + (ctx.seed % 3); // 2..4 lands in the last hour — always under 10
      const s = join(ctx.universeRoot, 'state'); mkdirSync(s, { recursive: true });
      const w = world(ctx.seed, past); seedLedger(s, w);
      const org = orgFile(ctx.universeRoot);
      const cards = loadCards();
      if (!cards.compiled) return fail('card-refused', (cards.refused ?? []).join(' · '));
      const lines: string[][] = [[], []];
      const run = (i: number): Promise<LandTickReport> => landGraphAgentTick(slowList(deps(s, w, org, [])), { memory: fileMemory(s), channel: l => { lines[i]!.push(l); } }, cards, NAMES);
      const [a, b] = await Promise.all([run(0), run(1)]);
      const locked = [a.locked, b.locked];
      if (JSON.stringify(locked) !== '[false,true]') return fail('two-ticks', locked);
      const tickTimes = [...new Set(readLedger(s).filter(r => r.event === 'decision').map(r => r.at))];
      if (JSON.stringify(tickTimes) !== JSON.stringify([NOW_ISO])) return fail('ledger-tick-times', tickTimes);
      const decided = readLedger(s).filter(r => r.event === 'decision').length;
      if (decided !== 2) return fail('ledger-decisions', decided);
      const fired = readJson(join(s, 'land-graph', 'fired.json'));
      if (fired?.at !== NOW_ISO || fired?.mode !== 'live') return fail('fire-stamp', fired);
      if (lines[1]!.length !== 0) return fail('locked-tick-spoke', lines[1]);
      const kpiLines = lines[0]!.map(l => l.replace(/ · \d\d:\d\dZ(?: · .*)?$/u, ''));
      if (JSON.stringify(kpiLines) !== JSON.stringify([`[기차 매니저 · 착지 KPI] 착지 ${past}/h < 10 (준비 0 · 슬롯 대기 0)`, '[기차 매니저 · 착지 KPI] 착지 가능 0% < 50% (0/2)'])) return fail('kpi-voice', kpiLines);
      if (cards.compiled.address !== 'TRAIN-MANAGER' || cards.compiled.voice.channel !== 'loop:train-manager') return fail('identity', [cards.compiled.address, cards.compiled.voice.channel]);
      // the shipped triggers: one graph runs the land body · the train manager's own body has no land node
      const tdir = join(REPO, 'graphs', 'triggers');
      const firers = readdirSync(tdir).filter(f => f.endsWith('.yaml')).filter(f => {
        const doc = parse(readFileSync(join(tdir, f), 'utf8')) as { nodes?: Array<{ recipe?: string }> } | null;
        return (doc?.nodes ?? []).some(n => n.recipe === 'cmd:land-steward-tick' || n.recipe === 'cmd:land-graph-tick');
      });
      if (JSON.stringify(firers) !== '["land-graph.yaml"]') return fail('firers', firers);
      const tm = parse(readFileSync(join(REPO, 'graphs', 'loop-agents', 'train-manager', 'agent.yaml'), 'utf8')) as { body: { nodes: Array<{ kind: string }> } };
      const tmKinds = tm.body.nodes.map(n => n.kind).filter(k => k === 'land-graph.tick' || k === 'kpi-voice');
      if (tmKinds.length !== 0) return fail('train-manager-runs-land', tmKinds);
      ctx.recorder.event('sup:land-absorb-one-tick', { past, locked, tickTimes, kpiLines });
      return { ok: true };
    },
  },
  {
    id: 'SUP-LAND-TICK-RECORD',
    title: 'LAND-STEWARD-TICK-RECORD: a tick still in flight after its body (slow cell sweep) already shows its fire time in land-graph/fired.json and the body lastTickAt · the rail canary land-tick-age reads fired.json',
    async run(ctx) {
      const s = join(ctx.universeRoot, 'state'); mkdirSync(s, { recursive: true });
      const w = world(ctx.seed, 3); seedLedger(s, w);
      const org = orgFile(ctx.universeRoot);
      const mem = fileMemory(s);
      let release!: () => void; let entered!: () => void;
      const gate = new Promise<void>(r => { release = r; }); const inSweep = new Promise<void>(r => { entered = r; });
      const cellSweep = async () => { entered(); await gate; return { version: null, since: NOW_ISO, scanned: 0, counts: {}, linked: [], unmatched: [] } as never; };
      const tick = landGraphAgentTick(deps(s, w, org, []), { memory: mem, channel: () => {}, cellSweep }, loadCards(), NAMES);
      await inSweep;
      const during = { fired: readJson(join(s, 'land-graph', 'fired.json'))?.at ?? null, lastTickAt: mem.readState().lastTickAt };
      release(); await tick;
      if (JSON.stringify(during) !== JSON.stringify({ fired: NOW_ISO, lastTickAt: NOW_ISO })) return fail('in-flight-record', during);
      const pack = parse(readFileSync(join(REPO, 'graphs', 'policies', 'rail-canary.yaml'), 'utf8')) as { probes: Array<{ id: string; read: { file?: string } }> };
      const probe = pack.probes.find(p => p.id === 'land-tick-age');
      if (probe?.read.file !== '{stateRoot}/land-graph/fired.json') return fail('canary-source', probe?.read ?? null);
      ctx.recorder.event('sup:land-tick-record', during);
      return { ok: true };
    },
  },
  {
    id: 'SUP-LAND-ABSORB-ADDRESS',
    title: 'absorbed land steward: LAND-STEWARD forwards to TRAIN-MANAGER (mail door ⊕ demoted-owner map) · agent list has train-manager, not land-steward · the old dir records the absorb',
    async run(ctx) {
      const book = readMailAddressBook([BUILTIN_MAIL_ADDRESSES_FILE]);
      const row = book.rows.get('LAND-STEWARD');
      if (row?.forward !== 'TRAIN-MANAGER') return fail('mail-forward', row ?? null);
      if (DEMOTED_AGENT_OWNER_SEATS['LAND-STEWARD'] !== 'TRAIN-MANAGER') return fail('owner-seat', DEMOTED_AGENT_OWNER_SEATS['LAND-STEWARD'] ?? null);
      const agentsDir = join(REPO, 'graphs', 'loop-agents');
      const listed = readdirSync(agentsDir).filter(n => existsSync(join(agentsDir, n, 'agent.yaml')));
      if (listed.includes('land-steward') || !listed.includes('train-manager')) return fail('agent-list', listed);
      const rec = parse(readFileSync(join(agentsDir, 'land-steward', 'RETIRED.yaml'), 'utf8')) as { absorbed?: { into?: string; moved?: { address?: { forward?: string } } } };
      if (rec.absorbed?.into !== 'train-manager' || rec.absorbed.moved?.address?.forward !== 'TRAIN-MANAGER') return fail('absorb-record', rec);
      ctx.recorder.event('sup:land-absorb-address', { forward: row.forward, seed: ctx.seed });
      return { ok: true };
    },
  },
];
