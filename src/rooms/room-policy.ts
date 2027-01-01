// ROOMS-LEDGER-P0 — graphs/policies/rooms.yaml, parsed and checked. Every number the Rooms ledger and the mention router
// use comes from that file; a malformed file throws here (no fallback numbers in code).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export type RoomAgentRuntime = 'cli' | 'mail' | 'persona';

export interface RoomAgentSpec {
  readonly address: string;
  readonly label: string;
  readonly runtime: RoomAgentRuntime;
  readonly command?: readonly string[];
}

export interface RoomAgentFamily {
  readonly prefix: string;
  readonly runtime: RoomAgentRuntime;
}

export interface RoomsPolicy {
  readonly ledger: {
    readonly bodyMaxChars: number;
    readonly titleMaxChars: number;
    readonly memoryWindow: number;
    readonly pageMax: number;
    readonly pageDefault: number;
    readonly membersMax: number;
    readonly agentsMax: number;
    readonly agentPostsPerMinute: number;
    readonly waitMaxMs: number;
    readonly requestMaxBytes: number;
    readonly cardOptionsMax: number;
    readonly cardLabelMaxChars: number;
  };
  readonly router: {
    readonly contextMessages: number;
    readonly replyTimeoutMs: number;
    readonly replyMaxChars: number;
    readonly contextLineMaxChars: number;
    readonly liveEveryMs: number;
    readonly growingMaxMs: number;
    readonly questionMaxMs: number;
    readonly questionsMax: number;
  };
  readonly agents: readonly RoomAgentSpec[];
  readonly families: readonly RoomAgentFamily[];
  readonly reactions: {
    readonly quick: readonly string[];
    readonly picker: readonly string[];
    readonly perMessageMax: number;
    readonly feedback: Readonly<Record<string, RoomFeedbackSignal>>;
  };
  readonly topicMaxChars: number;
  readonly pinsMax: number;
}

export type RoomFeedbackSignal = 'accept' | 'look-again' | 'redo';
const SIGNALS: ReadonlySet<string> = new Set<RoomFeedbackSignal>(['accept', 'look-again', 'redo']);

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ROOMS_POLICY_PATH = resolve(repoRoot, 'graphs', 'policies', 'rooms.yaml');

const obj = (v: unknown, where: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`rooms policy: ${where} must be a map`);
  return v as Record<string, unknown>;
};
const posInt = (o: Record<string, unknown>, key: string, where: string): number => {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new Error(`rooms policy: ${where}.${key} must be a positive integer`);
  return v;
};
const runtime = (v: unknown, where: string): RoomAgentRuntime => {
  if (v === 'cli' || v === 'mail' || v === 'persona') return v;
  throw new Error(`rooms policy: ${where}.runtime must be cli, mail or persona`);
};

export function parseRoomsPolicy(raw: unknown): RoomsPolicy {
  const root = obj(raw, 'root');
  const ledger = obj(root.ledger, 'ledger');
  const router = obj(root.router, 'router');
  const agentsRaw = root.agents;
  if (!Array.isArray(agentsRaw)) throw new Error('rooms policy: agents must be a list');
  const agents = agentsRaw.map((a, i): RoomAgentSpec => {
    const o = obj(a, `agents[${i}]`);
    if (typeof o.address !== 'string' || !/^agent:[a-z0-9-]{1,32}$/.test(o.address)) throw new Error(`rooms policy: agents[${i}].address must be agent:<name>`);
    if (typeof o.label !== 'string' || !o.label.trim()) throw new Error(`rooms policy: agents[${i}].label is required`);
    const rt = runtime(o.runtime, `agents[${i}]`);
    if (rt === 'cli' && (!Array.isArray(o.command) || o.command.length === 0 || o.command.some((c) => typeof c !== 'string' || !c)))
      throw new Error(`rooms policy: agents[${i}].command must be a non-empty string list`);
    return { address: o.address, label: o.label, runtime: rt, ...(rt === 'cli' ? { command: o.command as string[] } : {}) };
  });
  const familiesRaw = root.families;
  if (!Array.isArray(familiesRaw)) throw new Error('rooms policy: families must be a list');
  const families = familiesRaw.map((f, i): RoomAgentFamily => {
    const o = obj(f, `families[${i}]`);
    if (typeof o.prefix !== 'string' || !/^[a-z]+:$/.test(o.prefix)) throw new Error(`rooms policy: families[${i}].prefix must look like name:`);
    return { prefix: o.prefix, runtime: runtime(o.runtime, `families[${i}]`) };
  });
  const reactionsRaw = obj(root.reactions, 'reactions');
  const emojiList = (v: unknown, where: string): string[] => {
    if (!Array.isArray(v) || v.length === 0 || v.some((e) => typeof e !== 'string' || !e.trim() || e.length > 16)) throw new Error(`rooms policy: ${where} must be a non-empty emoji list`);
    return v as string[];
  };
  const picker = emojiList(reactionsRaw.picker, 'reactions.picker');
  const quick = emojiList(reactionsRaw.quick, 'reactions.quick');
  if (quick.some((e) => !picker.includes(e))) throw new Error('rooms policy: reactions.quick must be part of reactions.picker');
  const feedbackRaw = obj(reactionsRaw.feedback, 'reactions.feedback');
  const feedback: Record<string, RoomFeedbackSignal> = {};
  for (const [emoji, signal] of Object.entries(feedbackRaw)) {
    if (!picker.includes(emoji)) throw new Error(`rooms policy: reactions.feedback ${emoji} is not in reactions.picker`);
    if (typeof signal !== 'string' || !SIGNALS.has(signal)) throw new Error(`rooms policy: reactions.feedback ${emoji} must be accept, look-again or redo`);
    feedback[emoji] = signal as RoomFeedbackSignal;
  }
  const p: RoomsPolicy = {
    ledger: {
      bodyMaxChars: posInt(ledger, 'bodyMaxChars', 'ledger'),
      titleMaxChars: posInt(ledger, 'titleMaxChars', 'ledger'),
      memoryWindow: posInt(ledger, 'memoryWindow', 'ledger'),
      pageMax: posInt(ledger, 'pageMax', 'ledger'),
      pageDefault: posInt(ledger, 'pageDefault', 'ledger'),
      membersMax: posInt(ledger, 'membersMax', 'ledger'),
      agentsMax: posInt(ledger, 'agentsMax', 'ledger'),
      agentPostsPerMinute: posInt(ledger, 'agentPostsPerMinute', 'ledger'),
      waitMaxMs: posInt(ledger, 'waitMaxMs', 'ledger'),
      requestMaxBytes: posInt(ledger, 'requestMaxBytes', 'ledger'),
      cardOptionsMax: posInt(ledger, 'cardOptionsMax', 'ledger'),
      cardLabelMaxChars: posInt(ledger, 'cardLabelMaxChars', 'ledger'),
    },
    router: {
      contextMessages: posInt(router, 'contextMessages', 'router'),
      replyTimeoutMs: posInt(router, 'replyTimeoutMs', 'router'),
      replyMaxChars: posInt(router, 'replyMaxChars', 'router'),
      contextLineMaxChars: posInt(router, 'contextLineMaxChars', 'router'),
      liveEveryMs: posInt(router, 'liveEveryMs', 'router'),
      growingMaxMs: posInt(router, 'growingMaxMs', 'router'),
      questionMaxMs: posInt(router, 'questionMaxMs', 'router'),
      questionsMax: posInt(router, 'questionsMax', 'router'),
    },
    agents,
    families,
    reactions: { quick, picker, perMessageMax: posInt(reactionsRaw, 'perMessageMax', 'reactions'), feedback },
    topicMaxChars: posInt(root, 'topicMaxChars', 'root'),
    pinsMax: posInt(root, 'pinsMax', 'root'),
  };
  if (p.ledger.pageDefault > p.ledger.pageMax) throw new Error('rooms policy: ledger.pageDefault must not exceed ledger.pageMax');
  return p;
}

let cached: RoomsPolicy | undefined;
export function readRoomsPolicy(path: string = ROOMS_POLICY_PATH): RoomsPolicy {
  if (path === ROOMS_POLICY_PATH && cached) return cached;
  const parsed = parseRoomsPolicy(parseYaml(readFileSync(path, 'utf8')));
  if (path === ROOMS_POLICY_PATH) cached = parsed;
  return parsed;
}
