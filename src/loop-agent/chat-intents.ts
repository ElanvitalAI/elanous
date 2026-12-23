// ELS-LOOP-AGENT-CHAT (0.3.38 · OP · 대표 11-27 21:4x–21:5x «els 의 대화 라인을 루프 에이전트를 위해 업데이트 · 런 슈퍼바이저,
// 부검반, RLA, 수호자 등 말을 통해서 정책 조정하고 물어보는 대상이 많다 · 대화를 통해서 기억도 업데이트하고 도메인 팩도 바꾸고»).
//
// S: every loop agent already answers in a channel (`@loop:<id>` · `eln loop agent <id> voice`), but changing what it knows or
//    how it behaves still meant a terminal: `knowhow add --title …`, a hand edit of agent.yaml, a hand edit of the policy overlay.
// C: a person in ws:supervisors says «기억해: …», «정책: stale_record_min 90 → 60», «팩: providers.grok.weekly_cap_percent 60» —
//    and nothing happens, or the LLM voice improvises a change nobody reviewed.
// Q: how does a sentence in a channel become a reviewed, validated, audited change — the same for every loop agent?
// A: one deterministic layer in front of every voice: the sentence becomes a PROPOSAL CARD (what changes · the diff · the
//    lint verdict) that a person approves in the channel («승인 P-…» or `els channel ack` on the card). Only then is the
//    change written, and every write leaves a journal row (who · message id · diff hash · undo). «왜 실패했어?» is answered
//    from the journal alone, saying so when the journal has no reason.
//
// 세 얼굴: 관측 = <home>/proposals/<pid>.json (every card and its fate) ⊕ the journal row `chat-<kind>` on apply /
//          판단 근거 = agent.yaml lint (lintAgentYaml) · policy pack lint (lintPack over pack ⊕ overlay) · approver = the agent's
//          L0 ⊕ HQ seats (policySeats) ⊕ OP panes ⊕ a person's own terminal — no new gate /
//          수복과 인계 = the card carries the undo sentence; a stale card (file changed since) fails instead of overwriting.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Document, parse as parseYaml, parseDocument } from 'yaml';
import { lintPack, mergeRaw } from '../kit/resource-facts/llm-accounts.js';
import { appendJournal, failureWhyText, journalBrief, type JournalRow } from './journal.js';
import { addLesson, type AgentMemory } from './memory.js';
import { mergeOverlayText, overlayTextWith, policyKeys, readAgentOverlay, shippedPolicy, writeAgentOverlay } from './v3/agent-overlay.js';
import { lintAgentDir, lintAgentYaml } from './v3/agent-yaml.js';

export type Scalar = string | number | boolean | null;
export type ChatIntent =
  | { readonly kind: 'remember'; readonly store: 'knowhow' | 'lesson'; readonly text: string }
  | { readonly kind: 'policy'; readonly key: string; readonly from: number | null; readonly to: number }
  | { readonly kind: 'pack'; readonly pack: string; readonly path: readonly string[]; readonly from: Scalar | undefined; readonly to: Scalar }
  | { readonly kind: 'decide'; readonly approve: boolean; readonly pid: string | null }
  | { readonly kind: 'why-failed' }
  | { readonly kind: 'today' }
  | { readonly kind: 'bad'; readonly what: 'policy' | 'pack' | 'remember'; readonly why: string };

export const PACKS = ['llm-accounts'] as const;
export const PID_RE = /^P-[0-9a-f]{6}$/u;
const MENTION_HEAD = /^(?:\s*@[A-Za-z0-9._:-]+[\s,:]*)+/u;
const PREFIX_RE = /^(기억해|기억|remember|교훈|lesson|정책|policy|팩|pack)\s*[:：]\s*([\s\S]*)$/iu;
const DECIDE_RE = /^(승인|approve|거절|reject)(?:\s+(P-[0-9a-f]{6}))?(?:\s*\(ack\))?\s*[.!]?$/iu;
const WHY_RE = /(왜|원인|이유|why|reason)/iu;
const FAIL_RE = /(실패|fail)/iu;
const TODAY_RE = /(오늘|today)/iu;
const DID_RE = /(뭐\s*했|무엇을?\s*했|한\s*일|작업\s*내역|교정|활동|what did you do)/iu;
const KEY_RE = /^[A-Za-z][A-Za-z0-9_]*$/u;
const PATH_RE = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u;
const PARTICLES = new Set(['을', '를', '은', '는', '=', ':', '로', '으로', '에서', '부터', 'to', 'from']);

/** The text after leading mentions («@run-supervisor 정책: …» → «정책: …»). */
export const stripMentions = (text: string): string => text.replace(MENTION_HEAD, '').trim();

/** «60» · «60분» · «true» · «"x y"» → a scalar. */
export function scalarOf(t: string): Scalar {
  const s = t.trim().replace(/^["'«](.*)["'»]$/u, '$1');
  const n = /^(-?\d+(?:\.\d+)?)(?:분|개|건|%|시간|min|h)?$/u.exec(s);
  if (n) return Number(n[1]);
  if (s === 'true' || s === 'false') return s === 'true';
  if (s === 'null' || s === '~') return null;
  return s;
}

/** «X 90 → 60» · «X 를 60 으로» · «X을 60으로» · «X = 60» · «X 60» → {subject, from?, to}. */
export function parseChange(rest: string): { subject: string; from: string | undefined; to: string } | null {
  const tokens = rest.replace(/(→|->|=>)/gu, ' → ').replace(/=/gu, ' = ').trim().split(/\s+/u).filter(Boolean);
  if (tokens.length < 2) return null;
  const subject = tokens[0]!.replace(/(을|를|은|는)$/u, '');
  const clean = (t: string): string => t.replace(/(으로|로)$/u, '') || t;
  const rest2 = tokens.slice(1).filter(t => !PARTICLES.has(t));
  const arrow = rest2.indexOf('→');
  if (arrow >= 0) {
    const to = rest2[arrow + 1];
    if (!to) return null;
    const from = arrow > 0 ? rest2[arrow - 1] : undefined;
    return { subject, from: from === undefined ? undefined : clean(from), to: clean(to) };
  }
  const last = rest2[rest2.length - 1];
  return last ? { subject, from: undefined, to: clean(last) } : null;
}

/** One sentence → the chat intent it states (null = an ordinary question for the voice). Pure. */
export function parseChatIntent(raw: string): ChatIntent | null {
  const text = stripMentions(raw);
  const d = DECIDE_RE.exec(text);
  if (d) return { kind: 'decide', approve: /^(승인|approve)$/iu.test(d[1]!), pid: d[2] ?? null };
  const m = PREFIX_RE.exec(text);
  if (!m) return WHY_RE.test(text) && FAIL_RE.test(text) ? { kind: 'why-failed' } : TODAY_RE.test(text) && DID_RE.test(text) ? { kind: 'today' } : null;
  const head = m[1]!.toLowerCase(); const body = m[2]!.trim();
  if (head === '기억해' || head === '기억' || head === 'remember' || head === '교훈' || head === 'lesson') {
    if (!body) return { kind: 'bad', what: 'remember', why: '무엇을 기억할지 — 예: «기억해: test-host pregate 가 90분 넘으면 → pid 명령줄부터 본다»' };
    return { kind: 'remember', store: head === '교훈' || head === 'lesson' ? 'lesson' : 'knowhow', text: body.slice(0, 1_500) };
  }
  if (head === '정책' || head === 'policy') {
    const c = parseChange(body);
    if (!c || !KEY_RE.test(c.subject)) return { kind: 'bad', what: 'policy', why: 'agent.yaml policies 의 키 이름으로 — 예: «정책: stale_record_min 90 → 60» · «정책: cooldown_min 을 30 으로»' };
    const to = scalarOf(c.to); const from = c.from === undefined ? null : scalarOf(c.from);
    if (typeof to !== 'number' || (from !== null && typeof from !== 'number')) return { kind: 'bad', what: 'policy', why: `policies 값은 숫자다 (받은 값 «${c.to}»)` };
    return { kind: 'policy', key: c.subject, from, to };
  }
  // 팩 / pack
  let rest = body; let pack: string = PACKS[0];
  const first = rest.split(/\s+/u)[0] ?? '';
  if ((PACKS as readonly string[]).includes(first)) { pack = first; rest = rest.slice(first.length).trim(); }
  const c = parseChange(rest);
  if (!c || !PATH_RE.test(c.subject)) return { kind: 'bad', what: 'pack', why: '팩 경로(점으로) ⊕ 값 — 예: «팩: providers.grok.weekly_cap_percent 70 → 60» · «팩: providers.openai-codex.accounts.team.credits 를 until_reset 으로»' };
  return { kind: 'pack', pack, path: c.subject.split('.'), from: c.from === undefined ? undefined : scalarOf(c.from), to: scalarOf(c.to) };
}

// agent.yaml `policies:` line helpers live with the overlay (v3/agent-overlay.ts) — re-exported for callers of this layer.
export { policyKeys, policyLine, setPolicy } from './v3/agent-overlay.js';

// ── proposals ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type ProposalStatus = 'pending' | 'applied' | 'rejected' | 'failed';
interface ProposalBase {
  readonly v: 1; readonly pid: string; readonly at: string; readonly agent: string;
  readonly channel: string; readonly messageId: string; readonly proposedBy: string;
  readonly title: string; readonly diff: string; readonly diffHash: string; readonly undo: string;
  status: ProposalStatus; decidedBy?: string; decidedAt?: string; decidedIn?: string; result?: string;
}
export type Proposal = ProposalBase & (
  | { readonly kind: 'remember'; readonly spec: { readonly store: 'knowhow' | 'lesson'; readonly title: string; readonly situation: string; readonly prescription: string; readonly text: string; readonly measure?: string } }
  | { readonly kind: 'policy'; readonly spec: { readonly overlay: string; readonly agentDir: string; readonly key: string; readonly shipped: number; readonly hadKey: boolean; readonly fromValue: number; readonly toValue: number } }
  | { readonly kind: 'pack'; readonly spec: { readonly pack: string; readonly overlay: string; readonly path: readonly string[]; readonly fromValue: Scalar | undefined; readonly toValue: Scalar } });

export interface ChatInput { readonly text: string; readonly from: { readonly role: string; readonly pane?: string; readonly seat?: string }; readonly channel: string; readonly messageId: string }
export interface ChatReply { readonly text: string; readonly evidence: readonly string[]; readonly actions: readonly string[] }

export interface ChatDeps {
  readonly agent: string;
  readonly mem: AgentMemory;
  /** Seats that may approve (the agent's L0 ⊕ HQ policy seats). OP panes and a person's own terminal may too. */
  readonly approvers: ReadonlySet<string>;
  readonly supervisor: string;
  /** graphs/loop-agents/<id> when it holds an agent.yaml (null = no v3 definition — policy changes are refused). Never written. */
  readonly agentDir: string | null;
  /** AGENT-POLICY-OVERLAY: <state>/loop-agents/<id>/agent.overlay.yaml — where an approved «정책:» lands. */
  readonly agentOverlay: string;
  readonly triggersDir: string;
  readonly packPath: string;
  readonly overlayPath: string;
  /** After an overlay write: `eln loop trigger register --update` (the registry reads shipped ⊕ overlay). */
  readonly afterPolicyWrite: (agent: string) => { readonly ok: boolean; readonly line: string };
  readonly now: Date;
  readonly newPid?: () => string;
}

const speakerOf = (from: ChatInput['from']): string => (from.seat?.replace(/^loop:/u, '') || from.pane || from.role || 'UNKNOWN').toUpperCase();
const hash = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12);
const fmt = (v: Scalar | undefined): string => (v === undefined ? '(없음)' : typeof v === 'string' ? v : JSON.stringify(v));
const proposalsDir = (mem: AgentMemory): string => join(mem.root, 'proposals');
const writeAtomic = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  writeFileSync(tmp, text); renameSync(tmp, path);
};
export function saveProposal(mem: AgentMemory, p: Proposal): void { writeAtomic(join(proposalsDir(mem), `${p.pid}.json`), `${JSON.stringify(p, null, 1)}\n`); }
export function loadProposal(mem: AgentMemory, pid: string): Proposal | null {
  if (!PID_RE.test(pid)) return null;
  try { return JSON.parse(readFileSync(join(proposalsDir(mem), `${pid}.json`), 'utf8')) as Proposal; } catch { return null; }
}
export function listProposals(mem: AgentMemory): Proposal[] {
  const dir = proposalsDir(mem);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => /^P-[0-9a-f]{6}\.json$/u.test(f)).map(f => loadProposal(mem, f.slice(0, -5))).filter((p): p is Proposal => !!p).sort((a, b) => a.at.localeCompare(b.at));
}

const getPath = (obj: unknown, path: readonly string[]): unknown => path.reduce<unknown>((o, k) => (o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>)[k] : undefined), obj);
const readYamlRaw = (path: string): unknown => { try { return existsSync(path) ? parseYaml(readFileSync(path, 'utf8')) ?? {} : {}; } catch { return {}; } };

/** The overlay text with `path` set, and the lint of pack ⊕ that overlay. */
export function packCandidate(packPath: string, overlayPath: string, path: readonly string[], value: Scalar): { text: string; current: unknown; errors: string[] } {
  const base = readYamlRaw(packPath);
  const overlayText = existsSync(overlayPath) ? readFileSync(overlayPath, 'utf8') : '';
  const doc = overlayText.trim() ? parseDocument(overlayText) : new Document({});
  if (doc.errors.length) return { text: overlayText, current: undefined, errors: [`overlay ${overlayPath} unreadable: ${doc.errors[0]!.message}`] };
  const current = getPath(mergeRaw(base, doc.toJS() ?? {}), path);
  doc.setIn([...path], value);
  const text = doc.toString();
  const l = lintPack(mergeRaw(base, parseYaml(text) ?? {}));
  return { text, current, errors: [...l.errors, ...(l.pack ? [] : ['no usable pack'])] };
}

function card(p: Proposal, approvers: ReadonlySet<string>, supervisor: string, lint: string): string {
  const who = [...new Set([`L0 ${supervisor}`, ...[...approvers].filter(s => s !== supervisor)])].join(' · ');
  return [`📝 제안 ${p.pid} — ${p.title}`, ...p.diff.split('\n').map(l => `  ${l}`), `  ${lint}`,
    `승인: «승인 ${p.pid}» 라고 답하거나 이 줄을 els channel ack · 거절: «거절 ${p.pid}» · 승인 자리: ${who} · OP 탭 · 사람 터미널`].join('\n');
}

function propose(input: ChatInput, intent: Extract<ChatIntent, { kind: 'remember' | 'policy' | 'pack' }>, deps: ChatDeps): ChatReply {
  const pid = (deps.newPid ?? (() => `P-${randomBytes(3).toString('hex')}`))();
  const base = { v: 1 as const, pid, at: deps.now.toISOString(), agent: deps.agent, channel: input.channel, messageId: input.messageId, proposedBy: speakerOf(input.from), status: 'pending' as const };
  let p: Proposal; let lint: string;
  if (intent.kind === 'remember') {
    const match = intent.store === 'knowhow' ? /(?:^|\n)\s*(?:measure|재는 명령)\s*:\s*([^\n]*)/iu.exec(intent.text) : null;
    const measure = match?.[1]?.trim();
    const rule = match ? `${intent.text.slice(0, match.index)}${intent.text.slice(match.index + match[0].length)}`.trim() : intent.text;
    const [situation, prescription] = (() => { const parts = rule.split(/\s*(?:→|->|=>)\s*/u); return parts.length >= 2 ? [parts[0]!, parts.slice(1).join(' → ')] : [rule, rule]; })();
    const title = situation.replace(/\s+/gu, ' ').slice(0, 60);
    if (intent.store === 'knowhow' && !rule) return { text: `[${deps.agent}] Please provide a rule as well as a measurement command.`, evidence: [], actions: [] };
    const diff = intent.store === 'knowhow'
      ? `+ knowhow «${title}»\n+   상황: ${situation.slice(0, 200)}\n+   처방: ${prescription.slice(0, 200)}${measure ? `\n+   재는 명령: ${measure}` : ''}`
      : `+ lesson «${intent.text.slice(0, 200)}»`;
    p = { ...base, kind: 'remember', title: `기억 (${intent.store}) · ${deps.agent}`, diff, diffHash: hash(diff), undo: `손 편집: ${join(deps.mem.root, intent.store === 'knowhow' ? 'knowhow' : 'lessons.json')}`,
      spec: { store: intent.store, title, situation, prescription, text: intent.text, ...(measure ? { measure } : {}) } };
    lint = intent.store === 'knowhow' && !measure
      ? `→ knowhow 줄 하나 (${join(deps.mem.root, 'knowhow')}) · 참고: «재는 명령: <명령>» 을 함께 주면 측정 명령이 바로 채워진다`
      : `→ ${intent.store === 'knowhow' ? `knowhow 줄 하나 (${join(deps.mem.root, 'knowhow')})` : 'lesson 하나 (active)'}`;
  } else if (intent.kind === 'policy') {
    if (!deps.agentDir) return { text: `[${deps.agent}] 정책 제안 못 함 — agent.yaml 이 없다 (v3 정의가 있는 에이전트만 · eln loop agent lint)`, evidence: [], actions: ['propose-refused:policy'] };
    const text = readFileSync(join(deps.agentDir, 'agent.yaml'), 'utf8');
    const ship = shippedPolicy(text, intent.key);
    if (ship === null) return { text: `[${deps.agent}] 정책 제안 못 함 — policies 에 숫자 키 «${intent.key}» 가 없다 · 있는 키: ${policyKeys(text).join(', ') || '(없음)'}`, evidence: [], actions: ['propose-refused:policy'] };
    const ov = readAgentOverlay(deps.agentOverlay);
    if (ov.errors.length) return { text: `[${deps.agent}] 정책 제안 못 함 — 오버레이가 깨져 있다(지금은 무시되는 중): ${ov.errors.slice(0, 2).join(' · ')} · eln loop agent ${deps.agent} overlay show`, evidence: [], actions: ['propose-refused:policy'] };
    const hadKey = intent.key in ov.policies; const cur = hadKey ? ov.policies[intent.key]! : ship;
    const layer = (k: boolean): string => (k ? '[overlay]' : '[agent.yaml]');
    if (intent.from !== null && intent.from !== cur) return { text: `[${deps.agent}] 정책 제안 못 함 — 지금 ${intent.key} 는 ${cur} ${layer(hadKey)} 다 (말한 값 ${intent.from}) · 다시: «정책: ${intent.key} ${cur} → ${intent.to}»`, evidence: [], actions: ['propose-refused:policy'] };
    if (cur === intent.to) return { text: `[${deps.agent}] 바꿀 것 없음 — ${intent.key} 는 이미 ${intent.to} ${layer(hadKey)} 다`, evidence: [], actions: [] };
    const merged = mergeOverlayText(text, { ...ov.policies, [intent.key]: intent.to });
    const l = lintAgentYaml(merged.text, deps.agentDir, { triggersDir: deps.triggersDir });
    if (merged.errors.length || !l.ok || l.compiled?.policies[intent.key] !== intent.to) return { text: `[${deps.agent}] 정책 제안 못 함 — lint 거절(agent.yaml ⊕ overlay): ${[...merged.errors, ...l.errors].slice(0, 3).join(' · ') || `compiled ${intent.key} = ${String(l.compiled?.policies[intent.key])}`}`, evidence: [], actions: ['propose-refused:policy'] };
    const diff = `- policies.${intent.key}: ${cur} ${layer(hadKey)}\n+ policies.${intent.key}: ${intent.to} [overlay] (${deps.agentOverlay})`;
    p = { ...base, kind: 'policy', title: `정책 변경 · ${deps.agent} policies.${intent.key} (라이브 오버레이 · 설치본 agent.yaml 무변경)`, diff, diffHash: hash(`${deps.agentOverlay}\n${diff}`),
      undo: hadKey ? `정책: ${intent.key} ${intent.to} → ${cur}` : `eln loop agent ${deps.agent} overlay rm ${intent.key}`,
      spec: { overlay: deps.agentOverlay, agentDir: deps.agentDir, key: intent.key, shipped: ship, hadKey, fromValue: cur, toValue: intent.to } };
    lint = `lint ✓ (agent.yaml ⊕ overlay · eln loop agent lint ${deps.agent}${l.warnings.length ? ` · 경고 ${l.warnings.length}` : ''}) · 설치본 ${ship} [agent.yaml] · 승인 뒤 eln loop trigger register --update`;
  } else {
    if (!(PACKS as readonly string[]).includes(intent.pack)) return { text: `[${deps.agent}] 팩 제안 못 함 — 모르는 팩 ${intent.pack} (${PACKS.join(' · ')})`, evidence: [], actions: ['propose-refused:pack'] };
    const c = packCandidate(deps.packPath, deps.overlayPath, intent.path, intent.to);
    const dotted = intent.path.join('.');
    if (c.current === undefined) return { text: `[${deps.agent}] 팩 제안 못 함 — ${intent.pack} 에 ${dotted} 가 없다 (eln policy show ${intent.pack})`, evidence: [], actions: ['propose-refused:pack'] };
    if (c.current !== null && typeof c.current === 'object') return { text: `[${deps.agent}] 팩 제안 못 함 — ${dotted} 는 묶음이다 · 값(잎) 경로로`, evidence: [], actions: ['propose-refused:pack'] };
    if (intent.from !== undefined && intent.from !== c.current) return { text: `[${deps.agent}] 팩 제안 못 함 — 지금 ${dotted} 는 ${fmt(c.current as Scalar)} 다 (말한 값 ${fmt(intent.from)})`, evidence: [], actions: ['propose-refused:pack'] };
    if (c.current === intent.to) return { text: `[${deps.agent}] 바꿀 것 없음 — ${dotted} 는 이미 ${fmt(intent.to)} 다`, evidence: [], actions: [] };
    if (c.errors.length) return { text: `[${deps.agent}] 팩 제안 못 함 — eln policy lint ${intent.pack} 거절: ${c.errors.slice(0, 3).join(' · ')}`, evidence: [], actions: ['propose-refused:pack'] };
    const diff = `- ${dotted}: ${fmt(c.current as Scalar)}\n+ ${dotted}: ${fmt(intent.to)}`;
    p = { ...base, kind: 'pack', title: `팩 변경 · ${intent.pack} 라이브 오버레이 (${deps.overlayPath})`, diff, diffHash: hash(`${deps.overlayPath}\n${diff}`), undo: `팩: ${dotted} ${fmt(intent.to)} → ${fmt(c.current as Scalar)}`,
      spec: { pack: intent.pack, overlay: deps.overlayPath, path: intent.path, fromValue: c.current as Scalar, toValue: intent.to } };
    lint = `lint ✓ (eln policy lint ${intent.pack} · 팩 ⊕ 오버레이) · 다음 읽기부터 적용(재기동 없음)`;
  }
  saveProposal(deps.mem, p);
  deps.mem.appendCase({ at: p.at, kind: 'proposal', subject: p.pid, why: `${p.title} · ${p.diff.replace(/\n/gu, ' ')}`.slice(0, 400), refs: [`msg:${input.channel}#${input.messageId}`], decidedBy: p.proposedBy, supervisedBy: deps.supervisor });
  return { text: card(p, deps.approvers, deps.supervisor, lint), evidence: [`proposal:${p.pid}`, `diff:${p.diffHash}`], actions: [`propose:${p.kind}`] };
}

/** Write an approved proposal (re-validated against the file as it is NOW). Returns the line that happened. */
function apply(p: Proposal, deps: ChatDeps): { ok: boolean; line: string; target: string; before: string | null; after: string | null } {
  if (p.kind === 'remember') {
    if (p.spec.store === 'knowhow') {
      const measure = p.spec.measure?.trim();
      const kid = deps.mem.addKnowhow(
        { title: p.spec.title, situation: p.spec.situation, prescription: p.spec.prescription, kind: 'chat', ...(measure ? { measure } : {}) },
        p.decidedBy ?? 'CHAT',
        deps.now,
      );
      return { ok: true, line: `knowhow ${kid} 추가 (v${deps.mem.knowhow().meta.version})`, target: kid, before: null, after: p.spec.title };
    }
    const l = addLesson(deps.mem, p.spec.text, `chat:${p.channel}`, p.decidedBy ?? 'CHAT', deps.now);
    return { ok: true, line: `lesson ${l.id} 기록 (${l.status})`, target: l.id, before: null, after: l.text.slice(0, 200) };
  }
  if (p.kind === 'policy') {
    const { overlay, agentDir, key, toValue, fromValue } = p.spec;
    const file = join(agentDir, 'agent.yaml');
    if (!existsSync(file)) return { ok: false, line: `${file} 없음`, target: key, before: null, after: null };
    const text = readFileSync(file, 'utf8');
    const ov = readAgentOverlay(overlay);
    if (ov.errors.length) return { ok: false, line: `오버레이가 깨져 있다: ${ov.errors.slice(0, 2).join(' · ')}`, target: `policies.${key}`, before: null, after: null };
    const cur = ov.policies[key] ?? shippedPolicy(text, key);
    if (cur !== fromValue) return { ok: false, line: `policies.${key} 가 제안 뒤에 바뀌었다 (지금 ${String(cur)}) — 다시 말해 달라`, target: `policies.${key}`, before: null, after: null };
    const merged = mergeOverlayText(text, { ...ov.policies, [key]: toValue });
    const l = lintAgentYaml(merged.text, agentDir, { triggersDir: deps.triggersDir });
    if (merged.errors.length || !l.ok) return { ok: false, line: `lint 거절: ${[...merged.errors, ...l.errors].slice(0, 2).join(' · ')}`, target: `policies.${key}`, before: null, after: null };
    const prev = existsSync(overlay) ? readFileSync(overlay, 'utf8') : null;
    writeAgentOverlay(overlay, overlayTextWith(overlay, key, toValue, ` live policy overlay of ${deps.agent} — merged over graphs/loop-agents/${deps.agent}/agent.yaml · eln loop agent ${deps.agent} overlay show|diff|rm <key>`));
    // the loader's own view must now say «toValue from the overlay»; else put the file back (never half-applied)
    const seen = lintAgentDir(agentDir, { triggersDir: deps.triggersDir, overlayPath: overlay });
    if (seen.compiled?.policies[key] !== toValue || !seen.overlay?.keys.includes(key)) {
      if (prev === null) rmSync(overlay, { force: true }); else writeAtomic(overlay, prev);
      return { ok: false, line: `오버레이를 썼지만 로더가 ${key}=${String(seen.compiled?.policies[key])} 로 읽는다 — 되돌림 (${seen.warnings.filter(w => w.startsWith('overlay')).join(' · ')})`, target: `policies.${key}`, before: null, after: null };
    }
    const reg = deps.afterPolicyWrite(deps.agent);
    return { ok: true, line: `policies.${key} ${fromValue} → ${toValue} [overlay] 씀 (${overlay} · 설치본 agent.yaml 무변경) · trigger register --update ${reg.ok ? '✓' : `✘ ${reg.line.slice(0, 120)}`}`, target: `policies.${key}`, before: String(fromValue), after: String(toValue) };
  }
  const { overlay, path, toValue, fromValue } = p.spec;
  const c = packCandidate(deps.packPath, overlay, path, toValue);
  if (c.current !== fromValue) return { ok: false, line: `${path.join('.')} 가 제안 뒤에 바뀌었다 (지금 ${fmt(c.current as Scalar)}) — 다시 말해 달라`, target: path.join('.'), before: null, after: null };
  if (c.errors.length) return { ok: false, line: `eln policy lint 거절: ${c.errors.slice(0, 2).join(' · ')}`, target: path.join('.'), before: null, after: null };
  writeAtomic(overlay, c.text);
  return { ok: true, line: `${p.spec.pack} 오버레이 ${path.join('.')} ${fmt(fromValue)} → ${fmt(toValue)} 씀 (${overlay})`, target: path.join('.'), before: fmt(fromValue), after: fmt(toValue) };
}

function decide(input: ChatInput, intent: Extract<ChatIntent, { kind: 'decide' }>, deps: ChatDeps): ChatReply {
  const who = speakerOf(input.from);
  const may = input.from.role === 'op' || input.from.role === 'operator' || deps.approvers.has(who);
  const p = intent.pid ? loadProposal(deps.mem, intent.pid) : [...listProposals(deps.mem)].reverse().find(x => x.status === 'pending' && x.channel === input.channel) ?? null;
  if (!p) return { text: `[${deps.agent}] ${intent.pid ? `${intent.pid} 라는 제안이 없다` : '이 채널에 대기 중인 제안이 없다'}`, evidence: [], actions: [] };
  if (p.status !== 'pending') return { text: `[${deps.agent}] ${p.pid} 는 이미 ${p.status} (${p.decidedBy ?? '?'} ${p.decidedAt?.slice(5, 16) ?? ''})${p.result ? ` — ${p.result}` : ''}`, evidence: [`proposal:${p.pid}`], actions: [] };
  if (!may) return { text: `[${deps.agent}] ${p.pid} ${intent.approve ? '승인' : '거절'} 못 함 — ${who} 는 ${deps.agent} 의 L0·HQ 가 아니다 (승인 자리: L0 ${deps.supervisor} · ${[...deps.approvers].join(' · ')} · OP 탭 · 사람 터미널)`, evidence: [`proposal:${p.pid}`], actions: ['decide-refused'] };
  const at = deps.now.toISOString();
  p.decidedBy = who; p.decidedAt = at; p.decidedIn = `${input.channel}#${input.messageId}`;
  if (!intent.approve) {
    p.status = 'rejected'; p.result = `거절 by ${who}`; saveProposal(deps.mem, p);
    deps.mem.appendCase({ at, kind: 'proposal', subject: p.pid, why: `rejected by ${who}`, refs: [`msg:${input.channel}#${input.messageId}`], decidedBy: who, supervisedBy: deps.supervisor });
    return { text: `[${deps.agent}] ${p.pid} 거절 — 아무것도 바꾸지 않았다`, evidence: [`proposal:${p.pid}`], actions: ['reject'] };
  }
  let r: ReturnType<typeof apply>;
  try { r = apply(p, deps); } catch (e) { r = { ok: false, line: e instanceof Error ? e.message : String(e), target: p.pid, before: null, after: null }; }
  p.status = r.ok ? 'applied' : 'failed'; p.result = r.line; saveProposal(deps.mem, p);
  const row: JournalRow = {
    v: 1, at, agent: deps.agent, status: r.ok ? 'acted' : 'failed', action: `chat-${p.kind}`, target: r.target, what: r.line.slice(0, 300),
    why: `${p.pid} · 제안 ${p.channel}#${p.messageId} (${p.proposedBy}) · 승인 ${input.channel}#${input.messageId}`.slice(0, 300),
    before: r.before, after: r.after, evidence: [`proposal:${p.pid}`, `msg:${p.channel}#${p.messageId}`, `msg:${input.channel}#${input.messageId}`, `diff:${p.diffHash}`],
    undo: r.ok ? p.undo : null, source: 'voice', by: who, ...(r.ok ? {} : { reason: r.line.slice(0, 300) }),
  };
  try { appendJournal(deps.mem.root, [row]); } catch { /* the proposal file keeps the fate */ }
  deps.mem.appendCase({ at, kind: r.ok ? 'proposal-applied' : 'proposal-failed', subject: p.pid, why: r.line.slice(0, 400), refs: [`proposal:${p.pid}`, `diff:${p.diffHash}`], decidedBy: who, supervisedBy: deps.supervisor });
  return { text: r.ok ? `[${deps.agent}] ${p.pid} 적용 — ${r.line} · 일지 chat-${p.kind} (diff ${p.diffHash}) · 되돌리기: «${p.undo}»` : `[${deps.agent}] ${p.pid} 적용 실패 — ${r.line}`,
    evidence: [`proposal:${p.pid}`, `diff:${p.diffHash}`], actions: [r.ok ? `apply:${p.kind}` : `apply-failed:${p.kind}`] };
}

/** The chat layer in front of every loop agent's voice: a reply when the sentence is a chat intent, null otherwise. */
export function handleChat(input: ChatInput, deps: ChatDeps): ChatReply | null {
  const intent = parseChatIntent(input.text);
  if (!intent) return null;
  switch (intent.kind) {
    case 'bad': return { text: `[${deps.agent}] ${intent.what === 'policy' ? '정책' : intent.what === 'pack' ? '팩' : '기억'} 문장을 못 읽었다 — ${intent.why}`, evidence: [], actions: [] };
    // «오늘 뭐 했어?» — the journal, for every agent (guardian · judge-butler voices did not read it: «확인되지 않았습니다»).
    case 'today': return { text: `[${deps.agent}] ${journalBrief(deps.mem.root, deps.agent, deps.now).text}`, evidence: [`journal:${deps.agent}`], actions: [] };
    case 'why-failed': return { text: `[${deps.agent}] ${failureWhyText(deps.mem.root, deps.agent, deps.now)}`, evidence: [`journal:${deps.agent}`], actions: [] };
    case 'decide': return decide(input, intent, deps);
    default: return propose(input, intent, deps);
  }
}
