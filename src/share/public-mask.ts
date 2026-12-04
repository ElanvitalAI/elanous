// «공유로 나가는 텍스트» 가림 코어 — PWA(apps/pwa/src/lib/share-capture.ts) 와 루트 프로그램(ux-sim 시나리오) 이
// 같은 규칙을 쓴다. OP #125405: src/ → apps/pwa 직접 import 가 루트 tsc(tsconfig.gate.json)에 PWA paths 별칭
// (`@/nexus/client`) 를 끌어들여 TS2307 — 마스킹 코어는 «만드는 쪽(src/)» 에 두고 PWA 가 재수출한다
// (방향 선례: apps/pwa → src 상대경로 import — setup-recommend · mcp-wire-name).
//
// 규칙의 출처 주석은 원본(apps/pwa/src/lib/{share-capture,live-public}.ts) 에서 그대로 옮겼다:
//   SC1 «공유용 캡처»(beta) — 지금 화면을 가린 뒤 PNG 로 만들어 데몬에 올린다(티저·현장·보고용).
//   가림은 «그리기 전»에 한다: 화면 사본(DOM clone)의 마크업 «문자열 전체»(글자 ⊕ 속성)에 규칙을 건 뒤 그림으로 굽는다.
//     ① 이 기기의 실제 값(주소 host · 데몬 주소 · 연결 토큰)은 «글자 그대로» 지운다 — 패턴이 놓쳐도 남지 않게.
//     ② 내부 주소(사설·tailnet IP · *.ts.net · *.local · localhost:포트) · 토큰 모양 · 홈 경로 · 메일 · 계정 잔량/금액(Live 공개 가림 규칙).
//   Live «공개 캡처» 가림(🅢 09-28 10:3x — 공개 사진에 내부 계정 이름·크레딧 잔액·«API 환산 $» 가 실렸다).

const MASK = '•••';

const RULES: Array<[RegExp, string]> = [
  // tokens
  [/\b(?:elt|els)_[A-Za-z0-9_-]{8,}/g, MASK],
  [/\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{10,}/g, MASK],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, MASK],
  [/\bxox[abpr]-[A-Za-z0-9-]{10,}/g, MASK],
  [/\b\d{6,}:[A-Za-z0-9_-]{30,}\b/g, MASK], // Telegram bot token shape
  [/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi, `$1${MASK}`],
  [/([?&](?:token|access_token|key|auth|code)=)[^&\s"'<>]+/gi, `$1${MASK}`],
  // internal addresses (with an optional :port)
  [/\b(?:10|127)\.\d{1,3}\.\d{1,3}\.\d{1,3}(?::\d{2,5})?\b/g, MASK],
  [/\b192\.168\.\d{1,3}\.\d{1,3}(?::\d{2,5})?\b/g, MASK],
  [/\b172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}(?::\d{2,5})?\b/g, MASK],
  [/\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?::\d{2,5})?\b/g, MASK],
  [/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(?::\d{2,5})?\b/gi, 'tailnet-host'],
  [/\b[a-z0-9-]+\.local(?::\d{2,5})?\b/gi, 'local-host'],
  [/\blocalhost:\d{2,5}\b/gi, 'localhost'],
  // people
  [/\/(?:Users|home)\/[^/\s"'<>]+/g, '~'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, `${MASK}@${MASK}`],
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Values of THIS device that must never appear (host, daemon host, token). Short or empty values are ignored. */
export function shareLiterals(input: { pageHost?: string; baseUrl?: string; token?: string }): string[] {
  const out = new Set<string>();
  const add = (v: string | undefined) => { if (v && v.trim().length >= 4) out.add(v.trim()); };
  add(input.token);
  add(input.pageHost);
  if (input.baseUrl) {
    try { const u = new URL(input.baseUrl); add(u.host); add(u.hostname); add(input.baseUrl.replace(/\/$/, '')); } catch { add(input.baseUrl); }
  }
  return [...out].sort((a, b) => b.length - a.length);
}

export function makePublicMasker(names: readonly string[]): (text: string, accountScope: boolean) => string {
  const alias = new Map(names.map((n, i) => [n, `account-${i + 1}`]));
  const accountRe = names.length ? new RegExp(`(^|[^\\w-])(${names.map(escapeRe).sort((a, b) => b.length - a.length).join('|')})(?![\\w-])`, 'g') : null;
  // 호스트 이름(Pod 풀 기계 이름 · tailnet 주소 `*.ts.net`)도 공개 사진에 싣지 않는다 — 처음 본 순서로 `remote-N`.
  const hosts = new Map<string, string>();
  const hostAlias = (name: string) => {
    const key = name.toLowerCase();
    if (!hosts.has(key)) hosts.set(key, `remote-${hosts.size + 1}`);
    const alias = hosts.get(key)!;
    return name === name.toUpperCase() ? alias.toUpperCase() : alias;
  };
  return (text, accountScope) => {
    let out = text
      .replace(/\b[a-z0-9-]+\.tail[0-9a-f]+\.ts\.net\b/gi, 'tailnet-host')
      .replace(/\bmsb\d+\b/gi, (m) => hostAlias(m))
      // 이 기계(맥북) 약칭 — 카드·이슈 제목에 «mbp» 로 적힌다.
      .replace(/\bmbp\b/gi, (m) => (m === m.toUpperCase() ? 'LOCAL' : 'local'))
      .replace(/\/Users\/[^/\s"']+/g, '~')
      .replace(/(크레딧|credits?|💳)(\s*[:=]?\s*)[\d][\d,.]*/gi, '$1$2•••')
      .replace(/[\d][\d,.]*(\s*)(크레딧|credits?)/gi, '•••$1$2')
      .replace(/\$\s?[\d][\d,.]*/g, '$•••')
      // 잔량(«잔: default 7%» · «remaining 12%») — 계정 한도는 공개 사진에 싣지 않는다.
      .replace(/(잔량?|remaining|left)(\s*[:=]?\s*)(?:[A-Za-z0-9][\w.-]*\s+)?\d+(?:\.\d+)?\s?%/gi, '$1$2•••');
    if (accountScope && accountRe) out = out.replace(accountRe, (_m, pre: string, name: string) => `${pre}${alias.get(name) ?? 'account'}`);
    return out;
  };
}

/** Mask one string; `hits` counts replacements (shown to the person as «가린 항목 N개»). */
export function maskShareText(text: string, literals: readonly string[] = []): { text: string; hits: number } {
  let hits = 0;
  let out = text;
  for (const literal of literals) {
    const re = new RegExp(escapeRe(literal), 'g');
    out = out.replace(re, () => { hits++; return MASK; });
  }
  for (const [re, to] of RULES) out = out.replace(re, (...m: string[]) => { hits++; return to.replace('$1', m[1] ?? ''); });
  const publicMask = makePublicMasker([]);
  const after = publicMask(out, false);
  if (after !== out) hits++;
  return { text: after, hits };
}

/** Mask serialized markup: scripts out, form values blank, then every rule over text AND attributes. */
export function maskShareMarkup(markup: string, literals: readonly string[] = []): { markup: string; hits: number } {
  const stripped = markup
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<noscript\b[\s\S]*<\/noscript>/gi, '')
    .replace(/(<input\b[^>]*?\bvalue=)("[^"]*"|'[^']*')/gi, '$1""')
    .replace(/(<textarea\b[^>]*>)[\s\S]*?(<\/textarea>)/gi, '$1$2');
  const { text, hits } = maskShareText(stripped, literals);
  return { markup: text, hits };
}
