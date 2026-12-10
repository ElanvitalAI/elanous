// `eln loop agent room` — the supervisors' room (SUPERVISOR-REVIVE 3/3): give every v2 agent that has a body a channel voice
// (`els channel voice <id> -- eln loop agent <id> voice` · addressed as `@loop:<id>`) and let each one introduce itself in
// `ws:supervisors` with its KPI and L0 — the room is the list. Re-running is idempotent (declarations are rewritten; the
// intro lines are deduped by the channel's own duplicate rule).
import { dirname, join } from 'node:path';
import { cardsRoot, kpiLine, listCards, type AgentCard } from './card.js';
import { fileAgentMemory } from './memory.js';
import { hasBody } from './registry.js';
import { SUPERVISORS_CHANNEL, type ElsAsk } from './speak.js';

export interface RoomDeps {
  readonly cards: () => AgentCard[];
  /** ELS-LOOP-AGENT-CHAT: loop agents without a v2 card (judge-butler · guardian · land-steward …) — they get a voice too. */
  readonly others?: () => string[];
  readonly hasBody: (id: string) => boolean;
  readonly writeDecl: (id: string, command: readonly string[]) => void;
  readonly ask: ElsAsk;
  readonly selfCommand: () => string[];
  readonly kpiOf: (card: AgentCard) => string;
}

export function introLine(card: AgentCard, kpi: string): string {
  return `👋 @loop:${card.id} — ${card.name} · ${card.role || card.subject} · ${kpi} · L0 ${card.supervisor} · 물어보기: «@loop:${card.id} 왜 KPI 가 떨어졌어? / 지금 뭐 해? / 뭐가 막혀?»`;
}

/** The intro of a loop agent without a v2 card (its voice is its own door or facts only). */
export const otherIntroLine = (id: string): string =>
  `👋 @${id} — 물어보기 «@${id} 지금 뭐 해? / 왜 실패했어?» · 바꾸기 «@${id} 정책: <키> <옛값> → <새값>» · «기억해: …» · «팩: <경로> <값>» (제안 카드 → 승인)`;

/** ELS-LOOP-AGENT-CHAT: every loop agent gets a voice (`eln loop agent <id> voice` — the chat layer first, then its body's
 *  voice, its own door, or facts only), so `@<id>` works for all of them, not only the ones with a v2 body. */
export async function openRoom(deps: RoomDeps): Promise<{ registered: string[]; skipped: string[]; spoken: string[]; refused: string[] }> {
  const registered: string[] = []; const skipped: string[] = []; const spoken: string[] = []; const refused: string[] = [];
  const say = async (id: string, body: string): Promise<void> => {
    const r = await deps.ask({ op: 'channel', action: 'loop-say', channel: SUPERVISORS_CHANNEL, loop: id, body, refs: [`loop:${id}`] }).catch(e => ({ exitCode: 1, message: String(e) }));
    (r.exitCode === 0 ? spoken : refused).push(id);
  };
  const cards = deps.cards();
  for (const card of cards) {
    deps.writeDecl(card.id, [...deps.selfCommand(), 'loop', 'agent', card.id, 'voice']);
    registered.push(card.id);
    await say(card.id, introLine(card, deps.hasBody(card.id) ? deps.kpiOf(card) : 'KPI — (몸 없음 · 사실만 답함)'));
  }
  for (const id of deps.others?.() ?? []) {
    if (cards.some(c => c.id === id)) continue;
    deps.writeDecl(id, [...deps.selfCommand(), 'loop', 'agent', id, 'voice']);
    registered.push(id);
    await say(id, otherIntroLine(id));
  }
  return { registered, skipped, spoken, refused };
}

export function liveRoomDeps(): RoomDeps {
  const { writeLoopVoiceDecl } = require('../els/loop-voice.js') as typeof import('../els/loop-voice.js');
  const { elsSocketPath } = require('../els/server.js') as typeof import('../els/server.js');
  const { requestEls } = require('../els/client.js') as typeof import('../els/client.js');
  const { selfCommand } = require('../els/channel-cli.js') as typeof import('../els/channel-cli.js');
  const stateRoot = (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
  return {
    cards: () => listCards().cards,
    others: () => {
      const { readdirSync, existsSync } = require('node:fs') as typeof import('node:fs');
      const { VOICE_DOORS } = require('./registry.js') as typeof import('./registry.js');
      const root = cardsRoot();
      const dirs = existsSync(root) ? readdirSync(root).filter(n => /^[a-z0-9][a-z0-9-]*$/u.test(n) && (existsSync(join(root, n, 'agent.yaml')) || existsSync(join(root, n, 'goal.yaml')))) : [];
      return [...new Set([...dirs, ...Object.keys(VOICE_DOORS)])].sort();
    },
    hasBody,
    writeDecl: (id, command) => writeLoopVoiceDecl(join(dirname(elsSocketPath()), 'loops'), id, command),
    ask: (request) => requestEls(elsSocketPath(), request as unknown as Parameters<typeof requestEls>[1], 5_000),
    selfCommand: () => selfCommand(),
    kpiOf: (card) => kpiLine(card.kpi, fileAgentMemory(stateRoot, card.id, card.supervisor).readState().lastKpi),
  };
}
