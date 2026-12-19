// kit/decision-parity — DIRECTOR-BRAIN-PARITY (대표 12-19 08:3x «claude · agy · codex 어느 두뇌로 해도 같은 품질»).
// The structure a decision turn gets, so quality does not lean on the model remembering it:
//   ① decision template — a decision is a «### 결정» block with six required fields; a block with an empty field is
//      not a decision (the turn is asked once to fill it, then the decision is rejected).
//   ② rule recall — the situation's words pick the matching lines of the director rules (OPS-RULES «OP 지휘자 규칙»)
//      and recent DECISIONS rows; they ride the turn input as evidence lines (fixed order · fixed size · same bytes on
//      every provider).
// Pure: no I/O here (live.ts reads the files). Faces: observe = judgeDecisionReply verdict (debug `decision-parity`) ·
// judge = the six fields · heal = one repair ask, then reject with the missing fields named.

export interface DecisionField { readonly key: DecisionFieldKey; readonly label: string; readonly hint: string }
export type DecisionFieldKey = 'situation' | 'options' | 'rule' | 'owner' | 'due' | 'rollback';

export const DECISION_FIELDS: readonly DecisionField[] = [
  { key: 'situation', label: '상황', hint: '관측 사실 한 줄(숫자·출처)' },
  { key: 'options', label: '선택지', hint: '둘 이상 · 고른 것에 ✔' },
  { key: 'rule', label: '적용 규칙', hint: '아래 «근거 규칙» 의 [R번호] 또는 👑 지시 ID' },
  { key: 'owner', label: '주인', hint: '행동 몸이 있는 자리·기관(이름만 있는 자리 금지)' },
  { key: 'due', label: '기한', hint: 'KST 시각' },
  { key: 'rollback', label: '되돌림', hint: '틀렸을 때 되돌리는 한 줄' },
];

export const DECISION_HEADER = '### 결정';
export const DECISION_PARITY_HEADER = '## 결정 근거 (DECISION-PARITY)';

const EMPTY_VALUES = new Set(['', '-', '—', '?', '없음', '미정', 'tbd', 'todo', 'n/a', '...', '…', '(없음)', '<>']);

/** Pure: the template paragraph the turn input carries. */
export function decisionTemplateText(): string {
  return [
    `결정(배정·보류·소집·승인·거절·우선순위 변경)을 내리면 반드시 아래 꼴의 블록으로 쓴다 — 결정마다 한 블록. 빈 칸이 있으면 결정이 아니다(다시 묻고, 그래도 비면 반려).`,
    DECISION_HEADER,
    ...DECISION_FIELDS.map((f) => `- ${f.label}: <${f.hint}>`),
  ].join('\n');
}

export interface ParsedDecision {
  readonly index: number;
  /** The number in the block header (`### 결정 #2`) — a repair names the original decision it answers by it. */
  readonly ref: number | null;
  readonly fields: Readonly<Partial<Record<DecisionFieldKey, string>>>;
  readonly missing: readonly DecisionFieldKey[];
}

export interface DecisionVerdict {
  /** none = the reply made no decision · ok = every decision block is complete · incomplete = a decision lacks a field. */
  readonly verdict: 'none' | 'ok' | 'incomplete';
  readonly decisions: readonly ParsedDecision[];
}

const norm = (v: string): string => v.trim().replace(/^[`*_"'<\s]+|[`*_"'>\s]+$/gu, '').trim();
const HINTS = new Set(DECISION_FIELDS.map((f) => f.hint));
/** Empty = blank, a placeholder word, or the template hint echoed back. */
const isEmpty = (v: string | undefined): boolean => v === undefined || EMPTY_VALUES.has(norm(v).toLowerCase()) || HINTS.has(norm(v));
const labelRe = (label: string): RegExp => new RegExp(`^\\s*(?:[-*•]\\s*)?(?:\\*\\*)?${label.replace(/[()]/gu, '\\$&')}(?:\\*\\*)?(?:\\s*\\([^)]*\\))?\\s*[:：]\\s*(.*)$`, 'u');
/** A free-form decision line outside a block («결정: …» · «**결정**: …»): a decision made without the template. */
const LOOSE_DECISION = /^\s*(?:[-*•]\s*)?(?:\*\*)?결정(?:\*\*)?\s*[:：]\s*\S/u;

/** Pure: the decision blocks of a reply (⊕ loose «결정:» lines, which miss every field but the situation). */
export function parseDecisions(reply: string, opts: { isActionBody?: (owner: string) => boolean } = {}): ParsedDecision[] {
  const lines = reply.split(/\r?\n/u);
  const out: ParsedDecision[] = [];
  let current: Partial<Record<DecisionFieldKey, string>> | null = null;
  let currentRef: number | null = null;
  const close = (): void => {
    if (!current) return;
    const fields = current;
    const missing = DECISION_FIELDS.map((f) => f.key).filter((k) => isEmpty(fields[k]));
    if (!missing.includes('owner') && opts.isActionBody && !opts.isActionBody(norm(fields.owner!))) missing.push('owner');
    out.push({ index: out.length, ref: currentRef, fields, missing });
    currentRef = null;
    current = null;
  };
  for (const line of lines) {
    if (/^\s*#{2,4}\s*결정(?![가-힣])/u.test(line)) {
      close(); current = {};
      const n = /결정\s*#\s*(\d{1,3})/u.exec(line);
      currentRef = n ? Number(n[1]) : null;
      continue;
    }
    if (current) {
      if (/^\s*#{1,4}\s/u.test(line)) { close(); continue; }
      for (const f of DECISION_FIELDS) {
        const m = labelRe(f.label).exec(line);
        if (m) { current[f.key] = m[1] ?? ''; break; }
      }
      continue;
    }
    if (LOOSE_DECISION.test(line)) {
      current = { situation: line.replace(/^.*?결정(?:\*\*)?\s*[:：]\s*/u, '') };
      close();
    }
  }
  close();
  return out;
}

/** Pure: the verdict of a reply. */
export function judgeDecisionReply(reply: string, opts: { isActionBody?: (owner: string) => boolean } = {}): DecisionVerdict {
  const decisions = parseDecisions(reply, opts);
  if (!decisions.length) return { verdict: 'none', decisions };
  return { verdict: decisions.some((d) => d.missing.length) ? 'incomplete' : 'ok', decisions };
}

const labelOf = (k: DecisionFieldKey): string => DECISION_FIELDS.find((f) => f.key === k)!.label;

/** Pure: the one repair ask for an incomplete verdict. */
export function decisionRepairPrompt(v: DecisionVerdict): string {
  const rows = v.decisions.filter((d) => d.missing.length).map((d) => `- 결정 #${d.index + 1}: 빈 칸 = ${d.missing.map(labelOf).join(' · ')}`);
  return [
    '[결정 템플릿 점검] 직전 답의 결정에 빈 칸이 있다. 아래 결정마다 블록 하나씩 다시 쓰되 빈 칸을 채운다. 블록 제목은 `### 결정 #<번호>` 로 원래 번호를 그대로 단다(번호 없는 블록·같은 번호 두 번은 한 번만 센다). 채울 수 없으면 그 결정은 «보류»로 바꾸고 이유를 적는다.',
    ...rows,
    '',
    decisionTemplateText(),
  ].join('\n');
}

/** Pure: does the repair answer every incomplete decision of the first answer, one numbered block each (`### 결정 #n`)?
 *  A block without a number, or a second block for the same number, answers nothing more. Returns the numbers still owed. */
export function unrepairedDecisions(first: DecisionVerdict, repair: DecisionVerdict): number[] {
  const done = new Set<number>();
  for (const d of repair.decisions) if (d.ref !== null && !d.missing.length) done.add(d.ref);
  return first.decisions.filter((d) => d.missing.length).map((d) => d.index + 1).filter((n) => !done.has(n));
}

/** Pure: the notice a still-incomplete decision gets (the reply keeps its text; the decision is marked rejected). */
export function decisionRejectNotice(v: DecisionVerdict): string {
  const rows = v.decisions.filter((d) => d.missing.length).map((d) => `#${d.index + 1}(${d.missing.map(labelOf).join('·')})`);
  return `⛔ 결정 반려 — 필수 칸 빈 결정 ${rows.join(' ')} · 집행하지 않는다(DECISION-PARITY).`;
}

// ── rule recall ─────────────────────────────────────────────────────────────

export interface DirectorRule { readonly id: string; readonly section: string; readonly text: string }

/** Pure: the rule lines (`- …`) of one `## <heading>` section, numbered in file order (R1…). */
export function parseRuleSection(markdown: string, heading = 'OP 지휘자 규칙'): DirectorRule[] {
  const lines = markdown.split(/\r?\n/u);
  const start = lines.findIndex((l) => /^##\s/u.test(l) && l.includes(heading));
  if (start < 0) return [];
  const out: DirectorRule[] = [];
  let section = '';
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^##\s/u.test(l)) break;
    const sub = /^###\s+(.+)$/u.exec(l);
    if (sub) { section = sub[1]!.replace(/\s*\(.*\)\s*$/u, '').trim(); continue; }
    const item = /^\s*-\s+(.+)$/u.exec(l);
    if (item) out.push({ id: `R${out.length + 1}`, section, text: item[1]!.trim() });
  }
  return out;
}

/** Words that carry meaning in a director situation (Korean runs ⊕ latin/number ids) — particles cut off a Korean run's tail. */
export function situationTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[가-힣]{2,}|[a-z][a-z0-9_.-]{1,}|\d+\/h/gu) ?? []) {
    const t = raw.replace(/(으로|에서|에게|까지|부터|이다|한다|하고|하면|이면|은|는|이|가|을|를|에|의|도|로|와|과)$/u, '');
    if (t.length >= 2 && !STOP.has(t)) out.add(t);
  }
  return out;
}
const STOP = new Set(['그리고', '하지', '않는다', '않고', '있다', '없다', '한다', '하는', '같은', '모든', '때는', '경우', 'the', 'and', '바로', '다음', '먼저', '뒤에', '안에서', '스스로']);

export interface RecallOpts { readonly topK?: number; readonly maxChars?: number }

/** Pure: the rules whose words overlap the situation most (score desc · file order on ties) — deterministic. */
export function recallRules(rules: readonly DirectorRule[], situation: string, opts: RecallOpts = {}): DirectorRule[] {
  const want = situationTokens(situation);
  const scored = rules.map((r, i) => {
    const toks = situationTokens(`${r.section} ${r.text}`);
    let score = 0;
    for (const t of toks) if (want.has(t)) score += t.length >= 4 ? 2 : 1;
    return { r, i, score };
  }).filter((x) => x.score > 0);
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return scored.slice(0, opts.topK ?? 6).map((x) => x.r);
}

/** Pure: the DECISIONS tsv rows (at · seat · key · text) that match the situation — newest first among equals. */
export function recallDecisionRows(tsv: string, situation: string, opts: RecallOpts = {}): string[] {
  const want = situationTokens(situation);
  const rows = tsv.split(/\r?\n/u).filter((l) => l.trim()).slice(-300);
  const scored = rows.map((l, i) => {
    const cols = l.split('\t');
    const text = `${cols[2] ?? ''} ${cols.slice(3).join(' ')}`;
    let score = 0;
    for (const t of situationTokens(text)) if (want.has(t)) score += t.length >= 4 ? 2 : 1;
    return { line: `${(cols[0] ?? '').slice(0, 16)} ${cols[2] ?? ''} — ${cols.slice(3).join(' ').replace(/\s+/gu, ' ').slice(0, 200)}`, i, score };
  }).filter((x) => x.score >= 2);
  scored.sort((a, b) => b.score - a.score || b.i - a.i);
  return scored.slice(0, opts.topK ?? 3).map((x) => x.line);
}

export interface ParityBlockInput {
  readonly rules: readonly DirectorRule[];
  readonly decisionsTsv?: string | null;
  readonly situation: string;
  readonly ruleTopK?: number;
  readonly decisionTopK?: number;
  /** Hard cap on the block (chars) — the same input gives the same bytes on every provider. */
  readonly maxChars?: number;
}

/** Pure: the one volatile block a decision turn carries — recalled rules ⊕ recalled decisions ⊕ the template. */
export function buildDecisionParityBlock(input: ParityBlockInput): string {
  const maxChars = input.maxChars ?? 4_000;
  const rules = recallRules(input.rules, input.situation, { topK: input.ruleTopK ?? 6 });
  const decisions = input.decisionsTsv ? recallDecisionRows(input.decisionsTsv, input.situation, { topK: input.decisionTopK ?? 3 }) : [];
  const template = decisionTemplateText();
  const head = [DECISION_PARITY_HEADER, '이 상황 단어로 회상한 지휘자 규칙·지난 결정 — 결정의 «적용 규칙» 칸에 [R번호]로 인용한다(기억에 기대지 않는다).'];
  const ruleLines = rules.length ? rules.map((r) => `- [${r.id} · ${r.section || '규칙'}] ${r.text}`) : ['- (상황과 맞는 규칙 없음 — 👑 지시 ID 또는 «규칙 없음: 이유» 를 적는다)'];
  const decisionLines = decisions.length ? ['지난 결정(DECISIONS):', ...decisions.map((d) => `- ${d}`)] : [];
  const fixed = head.join('\n').length + template.length + 4;
  const budget = Math.max(0, maxChars - fixed);
  const body: string[] = [];
  let used = 0;
  for (const line of [...ruleLines, ...decisionLines]) {
    const cut = line.length > 400 ? `${line.slice(0, 399)}…` : line;
    if (used + cut.length + 1 > budget) break;
    body.push(cut); used += cut.length + 1;
  }
  return [...head, ...body, '', template].join('\n');
}
