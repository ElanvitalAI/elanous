// ROOMS-LEDGER-P0 — `eln room create|list|post|tail|invite|members`: the CLI twin of the Nexus `/v1/rooms` surface.
// It speaks to the local daemon with the owner credential (the same address and token as every daemon CLI), so it acts as
// the daemon owner; `post --as <agent>` is how an invited seat/hand/elan answers a pointer mail from the room.
import type { Command } from 'commander';
import { ensureAuthToken } from '../auth/acp-token.js';
import { localNexusBaseUrl } from '../nexus/local-endpoint.js';
import { buildRoomViewFromLedger, type RoomOptions, type RoomView } from '../council-room/view.js';

export interface RoomCliDeps {
  readonly fetch?: typeof fetch;
  readonly baseUrl?: () => string | undefined;
  readonly token?: () => string;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
  readonly setExitCode?: (code: number) => void;
}

interface RoomMessageView { readonly seq: number; readonly at: number; readonly from: string; readonly fromName?: string; readonly kind: string; readonly body: string; readonly id: string; readonly thread?: string }

export function formatRoomLine(m: RoomMessageView): string {
  const time = new Date(m.at).toISOString().slice(11, 16);
  const who = m.kind === 'system' ? '·' : (m.fromName ?? m.from);
  return `#${m.seq} ${time} ${who}${m.thread ? ' ↳' : ''}: ${m.body}`;
}

export function registerRoomCommands(program: Command, deps: RoomCliDeps = {}): void {
  const out = deps.out ?? ((l: string) => console.log(l));
  const err = deps.err ?? ((l: string) => console.error(l));
  const setExit = deps.setExitCode ?? ((c: number) => { process.exitCode = c; });
  const doFetch = deps.fetch ?? fetch;

  const call = async (method: string, path: string, body?: unknown): Promise<Record<string, unknown> | undefined> => {
    const base = (deps.baseUrl ?? (() => localNexusBaseUrl()))();
    if (!base) { err('room: Nexus is not running on this host (elanous nexus start)'); setExit(1); return undefined; }
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${(deps.token ?? (() => ensureAuthToken().token))()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) { err(`room: ${String(payload.message ?? payload.error ?? res.status)}`); setExit(1); return undefined; }
    return payload;
  };
  const list = (v: string | undefined): string[] | undefined => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);

  const room = program.command('room').description('Rooms — chat with members of your space and invited agents (@codex · @claude · elan/seat/hand)');

  room.command('council-view <ledger>')
    .description('Project a council ledger through the shipped view@1 entry')
    .option('--mode <mode>', 'replay or live', 'replay')
    .option('--dimension <dimension>', '2d or 3d', '2d')
    .option('--surface <surface>', 'desktop or pwa', 'desktop')
    .option('--red-cells <stages>', 'comma-separated red terrain stages')
    .option('--customers <names>', 'comma-separated customer names to mask')
    .option('--json', 'JSON output')
    .action((ledger: string, o: { mode: string; dimension: string; surface: string; redCells?: string; customers?: string; json?: boolean }) => {
      const allowed = (value: string, values: readonly string[], name: string): string => {
        if (!values.includes(value)) throw new Error(`room council-view: ${name} must be ${values.join(' or ')}`);
        return value;
      };
      const options: RoomOptions = {
        mode: allowed(o.mode, ['replay', 'live'], 'mode') as RoomOptions['mode'],
        dimension: allowed(o.dimension, ['2d', '3d'], 'dimension') as RoomOptions['dimension'],
        surface: allowed(o.surface, ['desktop', 'pwa'], 'surface') as RoomOptions['surface'],
        ...(o.redCells ? { redCells: list(o.redCells) } : {}),
        ...(o.customers ? { customers: list(o.customers) } : {}),
      };
      const view: RoomView = buildRoomViewFromLedger(ledger, options);
      out(o.json ? JSON.stringify(view) : `${view.status}${view.label ? ` · ${view.label}` : ` · ${view.turns.length} turns`}`);
    });

  room.command('list').description('Rooms you can see').option('--space <space>', 'org:<id> or personal:<id>').option('--json', 'JSON output')
    .action(async (o: { space?: string; json?: boolean }) => {
      const r = await call('GET', `/v1/rooms${o.space ? `?space=${encodeURIComponent(o.space)}` : ''}`);
      if (!r) return;
      if (o.json) { out(JSON.stringify(r)); return; }
      const rooms = (r.rooms ?? []) as Array<{ id: string; title: string; space: string; lastSeq: number; unread?: number; agents: string[] }>;
      if (!rooms.length) out('no rooms yet — eln room create "<title>"');
      for (const x of rooms) out(`${x.id}  ${x.title}  [${x.space}]  ${x.lastSeq} msgs${x.unread ? ` · ${x.unread} unread` : ''}${x.agents.length ? ` · agents: ${x.agents.join(', ')}` : ''}`);
    });

  room.command('create <title...>').description('Create a room (you join it)').option('--space <space>', 'org:<id> or personal:<id> (default: your first space)').option('--json', 'JSON output')
    .action(async (title: string[], o: { space?: string; json?: boolean }) => {
      let space = o.space;
      if (!space) {
        const me = await call('GET', '/v1/rooms');
        if (!me) return;
        space = ((me.spaces ?? []) as Array<{ id: string }>)[0]?.id;
      }
      const r = await call('POST', '/v1/rooms', { space, title: title.join(' ') });
      if (!r) return;
      const created = r.room as { id: string; title: string; space: string };
      out(o.json ? JSON.stringify(r) : `${created.id}  ${created.title}  [${created.space}]`);
    });

  room.command('post <room> <text...>').description('Post a message (@codex in the text or --to wakes an invited agent)')
    .option('--to <addresses>', 'comma list: agent:codex,elan:<name>,seat:<ID>,human:<id>')
    .option('--reply-to <messageId>', 'answer in this message\'s thread')
    .option('--as <agent>', 'post as an invited agent (operator on this host — how a seat/hand answers)')
    .option('--card <options>', 'with --as: a decision card, key:Label pairs — approve:Approve,reject:Reject')
    .option('--decision <ref>', 'with --card: the decisions-ledger id this card stands for')
    .option('--json', 'JSON output')
    .action(async (roomId: string, text: string[], o: { to?: string; replyTo?: string; as?: string; card?: string; decision?: string; json?: boolean }) => {
      const card = o.card ? { options: (list(o.card) ?? []).map((pair) => { const i = pair.indexOf(':'); return i > 0 ? { key: pair.slice(0, i), label: pair.slice(i + 1) } : { key: pair, label: pair }; }), ...(o.decision ? { decisionRef: o.decision } : {}) } : undefined;
      const r = await call('POST', `/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
        body: text.join(' '), ...(list(o.to) ? { to: list(o.to) } : {}), ...(o.replyTo ? { replyTo: o.replyTo } : {}), ...(o.as ? { as: o.as } : {}), ...(card ? { card } : {}),
      });
      if (!r) return;
      if (o.json) { out(JSON.stringify(r)); return; }
      const m = r.message as RoomMessageView;
      const routed = (r.routed ?? []) as string[], notInvited = (r.notInvited ?? []) as string[];
      out(`posted #${m.seq} ${m.id}${routed.length ? ` → waking ${routed.join(', ')}` : ''}${notInvited.length ? ` · not invited: ${notInvited.join(', ')}` : ''}`);
    });

  room.command('tail <room>').description('Print messages; --follow waits for new ones (long-poll, no polling loop)')
    .option('--after <seq>', 'start after this seq').option('--limit <n>', 'page size').option('--follow', 'keep waiting for new messages').option('--json', 'JSON lines')
    .action(async (roomId: string, o: { after?: string; limit?: string; follow?: boolean; json?: boolean }) => {
      let after = o.after !== undefined ? Number(o.after) : undefined;
      const print = (msgs: RoomMessageView[]): void => { for (const m of msgs) out(o.json ? JSON.stringify(m) : formatRoomLine(m)); };
      const first = await call('GET', `/v1/rooms/${encodeURIComponent(roomId)}/messages?${new URLSearchParams({ ...(after !== undefined ? { after: String(after) } : {}), ...(o.limit ? { limit: o.limit } : {}) })}`);
      if (!first) return;
      const msgs = (first.messages ?? []) as RoomMessageView[];
      print(msgs);
      after = msgs.length ? msgs[msgs.length - 1]!.seq : Number(first.lastSeq ?? 0);
      while (o.follow) {
        const page = await call('GET', `/v1/rooms/${encodeURIComponent(roomId)}/messages?after=${after}&waitMs=25000`);
        if (!page) return;
        const next = (page.messages ?? []) as RoomMessageView[];
        print(next);
        if (next.length) after = next[next.length - 1]!.seq;
      }
    });

  room.command('answer <room> <card> <choice>').description('Answer a decision card (the first answer closes it)')
    .action(async (roomId: string, cardId: string, choice: string) => {
      const r = await call('POST', `/v1/rooms/${encodeURIComponent(roomId)}/cards/${encodeURIComponent(cardId)}`, { choice });
      if (r) out(String((r.line as { body: string }).body));
    });

  room.command('invite <room> <agent>').description('Invite an agent: codex · claude · elan:<name> · seat:<ID> · hand:<ID>')
    .action(async (roomId: string, agent: string) => {
      const r = await call('POST', `/v1/rooms/${encodeURIComponent(roomId)}/agents`, { agent });
      if (r) out(`agents: ${((r.room as { agents: string[] }).agents).join(', ')}`);
    });

  room.command('members <room>').description('People and agents in the room').option('--json', 'JSON output')
    .action(async (roomId: string, o: { json?: boolean }) => {
      const r = await call('GET', `/v1/rooms/${encodeURIComponent(roomId)}`);
      if (!r) return;
      if (o.json) { out(JSON.stringify(r)); return; }
      const x = r.room as { title: string; members: Array<{ address: string; name?: string }>; agents: string[] };
      out(`${x.title}`);
      for (const m of x.members) out(`  person  ${m.name ?? m.address}  (${m.address})`);
      for (const a of x.agents) out(`  agent   ${a}${((r.working ?? []) as string[]).includes(a) ? '  · working' : ''}`);
    });
}
