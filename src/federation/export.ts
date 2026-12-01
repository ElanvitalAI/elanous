// FEDERATION-ONE-SHOT-UP — `eln federation export`: the live world (els ls panes ⊕ loop rows) folded into a federation.yaml draft
// for a person to review. Pure. What the existing declaration already says WINS (seats · spaces · loops · services · org · hq) —
// export only adds what is live and undeclared, so once today's org map is written down it is never overwritten by an old layout
// in the els journal (대표 16:1x «옛날 방식» — the journal remembers where tabs WERE, the declaration says where they BELONG).
// No secrets: commands are reduced to runtime ⊕ provider/model/profile (a `--resume <id>` and every other argument are dropped).
import { stringify } from 'yaml';
import { viewAgentOf } from './up-plan.js';
import { DEFAULT_HAND_MATCH, isDynamicHandId } from '../els/workspace-config.js';
// FEDERATION-DYNAMIC-HANDS (대표 12-01 22:0x «dynamic 한 손탭 내용은 별도로 표시»): hand tabs never enter the static seats / spaces —
// the live hands go to dynamic.hands.snapshot (reference only · the guardian's hand pool owns the number · up never reopens them).

type Row = Record<string, unknown>;
const rec = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);

export interface ExportPane { readonly host: string; readonly workspace: string; readonly workspaceId?: string; readonly seat?: string | null; readonly state: string; readonly command?: readonly string[] | null; readonly cwd?: string }
export interface ExportLoop { readonly agent: string; readonly address: string; readonly workspace: string; readonly viewTab: string | null }
export interface ExportInput {
  readonly base?: Row | null;
  readonly hosts: readonly { readonly name: string; readonly reach: string }[];
  readonly workspaces: readonly { readonly id: string; readonly name: string }[];
  readonly panes: readonly ExportPane[];
  readonly loops: readonly ExportLoop[];
  /** seat-roles.yaml hands.home_workspace ⊕ naming.hand.prefix — a hand belongs to the hand pool space wherever its tab sits. */
  readonly hands?: { readonly home: string; readonly prefix: string };
  readonly services?: Readonly<Record<string, { readonly launchd: string }>>;
  readonly home: string;
  /** RNR-MAP-ONE-SOURCE: org duty → the R&R A (liaison-map.yaml rnr) — fills a duty the declaration does not name (the declaration wins · lint flags a drift). */
  readonly rnrDuties?: Readonly<Record<string, string>>;
  /** ISO time written into dynamic.hands.snapshot.at (the CLI passes now · tests a literal). */
  readonly now?: string;
}

/** runtime ⊕ provider/model/profile of a launch command (null = not a seat runtime). */
export function runtimeOf(command: readonly string[] | null | undefined): Row | null {
  if (!command || !command.length) return { runtime: 'eln' }; // remote rows carry no command: the remote els opens eln seats
  const bin = command[0]!.split('/').pop()!;
  const arg = (flag: string) => { const i = command.indexOf(flag); return i >= 0 && command[i + 1] ? command[i + 1] : undefined; };
  if (bin === 'eln' || bin === 'elanous') { const provider = arg('--provider'), model = arg('--model'); return { runtime: 'eln', ...(provider ? { provider } : {}), ...(provider && model ? { model } : {}) }; }
  if (bin === 'codex') { const profile = arg('-p') ?? arg('--profile'); return { runtime: 'codex', ...(profile ? { profile } : {}) }; }
  if (bin === 'claude' || bin === 'cct') return { runtime: 'claude' };
  if (bin === 'agy') return { runtime: 'agy' };
  return null;
}

const tilde = (path: string, home: string) => (path === home ? '~' : path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path);

export function buildFederationExport(i: ExportInput): Row {
  const base = rec(i.base) ? i.base : {};
  const localHost = i.hosts.find(h => h.reach === 'local')?.name;
  const out: Row = { version: 1 };
  // root: the folder that holds seats/<ID> (seat cwd default) — from the first seat pane whose cwd ends in /seats/<seat>
  const rootPane = i.panes.find(p => p.seat && p.cwd?.endsWith(`/seats/${p.seat}`));
  out.root = base.root ?? (rootPane ? tilde(rootPane.cwd!.slice(0, -`/seats/${rootPane.seat}`.length), i.home) : undefined);
  if (out.root === undefined) delete out.root;
  const hosts: Row = rec(base.hosts) ? { ...base.hosts } : {};
  for (const h of i.hosts) if (h.reach !== 'local' && !hosts[h.name]) hosts[h.name] = { ssh: h.name };
  if (Object.keys(hosts).length) out.hosts = hosts;
  out.services = rec(base.services) ? base.services : { ...(i.services ?? {}) };
  // loops: declared ⊕ every loop agent (the space its live view tab sits in, else its membership space)
  const wsName = (id: string) => i.workspaces.find(w => w.id === id)?.name;
  const loops: Row = rec(base.loops) ? { ...base.loops } : {};
  for (const l of i.loops) {
    if (loops[l.agent]) continue;
    const viewWs = l.viewTab ? /:(w[0-9a-f]+)\//.exec(l.viewTab)?.[1] : undefined;
    loops[l.agent] = { space: (viewWs && wsName(viewWs)) ?? l.workspace };
  }
  if (Object.keys(loops).length) out.loops = loops;
  const loopNames = new Set(i.loops.flatMap(l => [l.agent.toUpperCase(), l.address.toUpperCase()]));
  // seats: declared ⊕ every seat pane (live first) that is not a loop
  const seats: Row = rec(base.seats) ? { ...base.seats } : {};
  const spaces: Record<string, { coordinator?: string; seats: string[]; rest: Row }> = {};
  const placed = new Map<string, string>();
  if (rec(base.spaces)) for (const [name, v] of Object.entries(base.spaces)) {
    if (!rec(v)) continue;
    const { coordinator, seats: members, ...rest } = v;
    const list = [...(typeof coordinator === 'string' && coordinator ? [coordinator] : []), ...(Array.isArray(members) ? members.filter((m): m is string => typeof m === 'string') : [])];
    spaces[name] = { ...(typeof coordinator === 'string' ? { coordinator } : {}), seats: [...new Set(list)], rest };
    for (const s of list) placed.set(s, name);
  }
  const bySeat = new Map<string, ExportPane>();
  for (const p of i.panes) {
    if (!p.seat || viewAgentOf(p.command) || loopNames.has(p.seat.toUpperCase())) continue;
    const prev = bySeat.get(p.seat);
    if (!prev || (prev.state === 'exited' && p.state !== 'exited')) bySeat.set(p.seat, p);
  }
  // the hand pool: matched by the declared globs, else the seat-roles prefix, else HAND-*
  const baseDyn = rec(base.dynamic) ? base.dynamic : {};
  const baseHands: Row = rec(baseDyn.hands) ? baseDyn.hands : {};
  const match = Array.isArray(baseHands.match) && baseHands.match.every(x => typeof x === 'string') ? baseHands.match as string[] : i.hands ? [`${i.hands.prefix}-*`] : DEFAULT_HAND_MATCH;
  const isHand = (id: string) => isDynamicHandId(id, match);
  const handHome = typeof baseHands.space === 'string' ? baseHands.space : i.hands?.home;
  for (const id of Object.keys(seats)) if (isHand(id)) delete seats[id];
  for (const [name, sp] of Object.entries(spaces)) {
    sp.seats = sp.seats.filter(x => !isHand(x));
    if (!sp.seats.length && !sp.coordinator && name === handHome && !Object.keys(sp.rest).length) delete spaces[name];
  }
  const liveHands: Row[] = [];
  for (const [id, p] of [...bySeat].sort(([a], [b]) => a.localeCompare(b))) {
    if (isHand(id)) {
      if (p.state !== 'exited') liveHands.push({ id, ...(runtimeOf(p.command) ?? {}), host: p.host === localHost ? 'local' : p.host, state: p.state });
      continue;
    }
    if (!seats[id]) {
      const rt = runtimeOf(p.command);
      if (!rt) continue;
      const host = p.host === localHost ? undefined : p.host;
      seats[id] = { ...rt, ...(host ? { host, remote: { allowed: true, hosts: [host] } } : {}) };
    }
    if (placed.has(id)) continue;
    const space = p.workspace;
    spaces[space] ??= { seats: [], rest: {} };
    spaces[space]!.seats.push(id); placed.set(id, space);
  }
  out.seats = seats;
  out.spaces = Object.fromEntries(Object.entries(spaces).map(([name, s]) => {
    const coordinator = s.coordinator ?? (s.seats.includes(name) ? name : '');
    return [name, { ...(coordinator ? { coordinator } : {}), seats: s.seats.filter(x => x !== coordinator).sort(), ...s.rest }];
  }));
  for (const k of ['hq', 'roles', 'grids', 'org']) if (base[k] !== undefined) out[k] = base[k];
  const handsDecl: Row = { ...baseHands }; delete handsDecl.snapshot;
  out.dynamic = { ...baseDyn, hands: {
    owner: 'GUARDIAN', source: 'hand-pool', policy: 'graphs/policies/burst-actuators.yaml#hand_pool', models: 'graphs/policies/llm/hands.yaml',
    ...(handHome ? { space: handHome } : {}), ...handsDecl,
    snapshot: { ...(i.now ? { at: i.now } : {}), note: 'reference only — the hand pool opens/closes these; up never does', live: liveHands.length, hands: liveHands },
  } };
  const fill = Object.entries(i.rnrDuties ?? {});
  if (fill.length) {
    const org: Row = rec(out.org) ? { ...out.org } : {};
    const duties: Row = rec(org.duties) ? { ...org.duties } : {};
    for (const [duty, a] of fill) if (duties[duty] === undefined) duties[duty] = a;
    out.org = { ...org, duties };
  }
  return out;
}

export function federationExportYaml(i: ExportInput, header: string): string {
  return `${header.split('\n').map(l => `# ${l}`.trimEnd()).join('\n')}\n${stringify(buildFederationExport(i), { lineWidth: 0 })}`;
}
