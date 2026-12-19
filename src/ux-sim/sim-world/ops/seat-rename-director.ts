// SEAT-RENAME-DIRECTOR (CEO 12-19 07:2x) — one address per body: DIRECTOR = the eln TUI seat (CEO window ⊕ federation console),
// OP = the OP Elan organ (coordinators' mail and prescriptions). The scene drives the real doors against a fake registry and
// fake seat sockets in ctx.universeRoot: ① a CEO request lands on the DIRECTOR panel (and on OP before the cutover — the way
// back) ② a coordinator's prescription stays addressed to the OP organ (no alias onto the seat) ③ DIRECTOR holds the OP seat's
// rights (els control · seat model writer · seat provider control · organ view talk) and reads the OP organ. No shadow mode.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { createCeoIngress, type CeoIngressFrame } from '../../../agent-events/ceo-ingress.js';
import { createCeoChannel } from '../../../els/ceo-channel.js';
import { defaultDecision } from '../../../els/control.js';
import { parseLiaisonMap } from '../../../kit/liaison/index.js';
import type { MessageEnvelope } from '../../../msg/msg-store.js';
import { loadElanLedgerPolicy, rxPath } from '../../../kit/elan-ledger/index.js';
import { sweepRxFile, triage } from '../../../kit/elan-ledger/rx.js';
import { crownSeat, isOpFaceSeat } from '../../../seat/director-seat.js';
import { authorizeSeatProviderControl } from '../../../seat/seat-control.js';
import { seatModelWriter } from '../../../seat/seat-model-desired.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const policy = (rel: string): Record<string, unknown> => parseYaml(readFileSync(join(repo, 'graphs', rel), 'utf8')) as Record<string, unknown>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SEAT-RENAME-DIRECTOR',
  title: 'CEO request → DIRECTOR panel · coordinator prescription → OP organ · DIRECTOR reads the OP organ with the OP seat rights',
  async run(ctx) {
    // ① CEO request → the seat. Before the cutover the registry has only OP; at 13:00 the TUI in seats/DIRECTOR adds its row.
    const before = [{ address: 'OP' }];
    const after = [{ address: 'OP' }, { address: 'DIRECTOR' }];
    const crown = { before: crownSeat(() => before), after: crownSeat(() => after), unreadable: crownSeat(() => { throw new Error('torn'); }) };
    ctx.recorder.event('crown-seat', crown);

    const filed: MessageEnvelope[] = [];
    const channel = createCeoChannel({
      stateDir: join(ctx.universeRoot, 'ceo'), allow: () => ['chat-1'], post: (e) => { filed.push(e); },
      arm: () => ({ cancel: () => {} }), crownSeat: () => crownSeat(() => after), log: () => {},
    });
    await channel.receive({ source: 'telegram', chatId: 'chat-1', senderId: 'ceo-1', messageId: 'm1', text: '착지 30/h 로', at: 1 });
    channel.stop();
    const ledgerTo = filed.map((e) => e.to);
    ctx.recorder.event('ceo-ledger', { to: ledgerTo });

    // the CEO frame goes to every OP-face socket; only the live DIRECTOR tab listens (the OP socket refuses the connect)
    const delivered: string[] = [];
    const ingress = createCeoIngress({
      ws: 'wop', allowedSenders: ['ceo-1'],
      clock: { now: () => 0, after: () => 0, cancel: () => {} },
      sessions: (seat) => seat === 'DIRECTOR' ? { send: (frame: CeoIngressFrame) => { if (frame.event.kind === 'ceo-message') delivered.push(seat); } } : undefined,
    });
    const accepted = ingress.submit({ source: 'telegram', sender: 'ceo-1', threadId: 'chat-1', messageId: 'm2', text: '보고' });
    const spoof = ingress.submit({ source: 'telegram', sender: 'DIRECTOR', threadId: 'chat-1', messageId: 'm3', text: '위장' });
    ingress.dispose();
    ctx.recorder.event('ceo-ingress', { accepted: accepted.ok, spoofRefused: !spoof.ok, delivered });

    // ② a coordinator prescription climbs to the OP organ, never to the DIRECTOR seat. The real prescription door (elan-ledger
    // triage: owner resolution over the real liaison map's deputy/up edges ⊕ the policy succession tail) writes the real ledger
    // file in the universe; the scene names only the primary owner (TC, the flow owner) and which bodies are down (TC and its
    // deputy COS — the liveness port, an outside boundary). The receiving actor is read back from the ledger. Then the real due
    // sweep (sweepRxFile) takes the next step past OP. The scene never names OP or DIRECTOR as a recipient.
    const liaisonMap = parseLiaisonMap(readFileSync(join(repo, 'graphs/policies/liaison-map.yaml'), 'utf8')).map!;
    const down = new Set(['TC', 'COS']);
    const liveness = {
      live: (a: string) => down.has(a.toUpperCase()) ? false : (liaisonMap.actors.get(a.toUpperCase())?.kind === 'loop' ? true : 'not-a-loop' as const),
      deputy: (a: string) => liaisonMap.actors.get(a.toUpperCase())?.deputy ?? null,
      up: (a: string) => liaisonMap.actors.get(a.toUpperCase())?.up ?? null,
    };
    const ledgerPolicy = loadElanLedgerPolicy();
    const t0 = new Date('2026-12-19T04:00:00.000Z');
    const written = triage(ctx.universeRoot, 'default', { elan: 'bottleneck-doctor' }, {
      id: 'rx-land-stage-1', elan: 'BOTTLENECK-DOCTOR', kpi: 'lands_per_hour', symptom: '착지 단계 7.5/h · 슬롯 부족',
      actor: 'TC', door: 'stage.slot-raise', due: new Date(t0.getTime() + 30 * 60_000).toISOString(), verify: 'lands_per_hour >= 22',
    }, t0, ledgerPolicy, { liveness, proxyCard: { card: () => true } });
    const ledgerFile = rxPath(ctx.universeRoot, 'default', { elan: 'bottleneck-doctor' }, ledgerPolicy);
    const pastDue = new Date(t0.getTime() + 31 * 60_000);
    sweepRxFile(ledgerFile, pastDue, () => null, ledgerPolicy);
    const ledgerRows = readFileSync(ledgerFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { actor: string; status: string });
    const prescription = {
      received: ledgerRows[0]?.actor, status: ledgerRows[0]?.status, returned: written.actor,
      directorEverActor: ledgerRows.some((r) => r.actor === 'DIRECTOR'),
      nextAfterMiss: ledgerRows.at(-1)?.actor,
    };
    ctx.recorder.event('prescription', { prescription, rows: ledgerRows.length });

    // ③ DIRECTOR = the OP seat: rights and the read of the OP organ
    const target = { workspace: 'wop', pane: 'p-organ', shell: false };
    const rights = {
      face: isOpFaceSeat('DIRECTOR'),
      elsRead: defaultDecision({ id: 'd', kind: 'eln', seat: 'DIRECTOR' }, target, 'read', false)?.allow ?? false,
      elsInput: defaultDecision({ id: 'd', kind: 'eln', seat: 'DIRECTOR' }, target, 'input', false)?.allow ?? false,
      handRefused: defaultDecision({ id: 'h', kind: 'eln', seat: 'HAND-01', workspaces: ['whnd'] }, target, 'input', false)?.allow === false,
      seatModelWriter: seatModelWriter('DIRECTOR'),
      providerControl: authorizeSeatProviderControl({ sender: 'DIRECTOR', target: 'TC', sameHost: true }),
      organViewTalk: ((policy('policies/organ-view.yaml') as { organs?: Record<string, { talk_peers?: string[] }> }).organs?.op?.talk_peers ?? []).includes('DIRECTOR'),
      directLand: ((policy('ops/direct-land.yaml') as { ops?: { rights?: { run?: string[] } } }).ops?.rights?.run ?? []).includes('DIRECTOR'),
    };
    const { map, errors } = parseLiaisonMap(readFileSync(join(repo, 'graphs/policies/liaison-map.yaml'), 'utf8'));
    const director = map?.actors.get('DIRECTOR');
    const liaison = { errors: errors.length, kind: director?.kind, up: director?.up, readsOp: director?.side.includes('OP') ?? false,
      opSideDirector: map?.actors.get('OP')?.side.includes('DIRECTOR') ?? false };
    ctx.recorder.event('director-rights', { rights, liaison });

    const actual = { crown, ledgerTo, ingress: { accepted: accepted.ok, spoofRefused: !spoof.ok, delivered }, prescription, rights, liaison };
    const expected = {
      crown: { before: 'OP', after: 'DIRECTOR', unreadable: 'OP' },
      ledgerTo: ['DIRECTOR'],
      ingress: { accepted: true, spoofRefused: true, delivered: ['DIRECTOR'] },
      prescription: { received: 'OP', status: 'handoff', returned: 'OP', directorEverActor: false, nextAfterMiss: 'CROWN' },
      rights: { face: true, elsRead: true, elsInput: true, handRefused: true, seatModelWriter: 'OP', providerControl: true, organViewTalk: true, directLand: true },
      liaison: { errors: 0, kind: 'seat', up: 'CROWN', readsOp: true, opSideDirector: true },
    };
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`expected ${JSON.stringify(expected)}\nactual   ${JSON.stringify(actual)}`);
    return { ok: true };
  },
}];
