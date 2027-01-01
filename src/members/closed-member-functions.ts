// THE-TABLE-DECIDES-THE-SERVER-MAY-CLOSE — four member functions the member server may CLOSE by saying so («closed» in its answer).
// Who may use a function is decided by the feature table (graphs/policies/feature-access.yaml), as before. No answer, an old server,
// an unreadable answer, signed out, offline: nothing is closed. A closed one has no entry and no «coming soon» line.
// No server import may enter this file: the web page asks the same question.

export const CLOSED_MEMBER_FUNCTION_IDS = ['skydive', 'atelier', 'voice', 'free-canvas'] as const;
export type ClosedMemberFunctionId = typeof CLOSED_MEMBER_FUNCTION_IDS[number];

export const CLOSED_MEMBER_FUNCTION_ROUTES: Readonly<Record<ClosedMemberFunctionId, string>> = {
  skydive: '/skydive',
  atelier: '/atelier',
  voice: '/voice-notes',
  'free-canvas': '/design/canvas',
};

const CLOSED_MEMBER_FUNCTION_LABELS: Readonly<Record<ClosedMemberFunctionId, { en: string; ko: string }>> = {
  skydive: { en: 'Skydive', ko: '스카이다이브' },
  atelier: { en: 'Atelier', ko: '아틀리에' },
  voice: { en: 'Voice', ko: '음성' },
  'free-canvas': { en: 'Free canvas', ko: '자유 캔버스' },
};

export interface MemberFunctionAvailability {
  readonly id: ClosedMemberFunctionId;
  readonly name: { readonly en: string; readonly ko: string };
  readonly route: string;
  readonly state: 'open' | 'closed';
}

const idSet = new Set<string>(CLOSED_MEMBER_FUNCTION_IDS);

export function isClosedMemberFunctionId(id: string): id is ClosedMemberFunctionId {
  return idSet.has(id);
}

/** The server's answer. Only a row that says «closed» closes its function; a missing or unreadable list closes nothing. */
export function readMemberFunctionAvailability(raw: unknown): readonly MemberFunctionAvailability[] {
  const closed = new Set<ClosedMemberFunctionId>();
  const rows = raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray((raw as { functions?: unknown }).functions)
    ? (raw as { functions: unknown[] }).functions : [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const id = (row as { id?: unknown }).id;
    const state = (row as { state?: unknown }).state;
    if (typeof id === 'string' && isClosedMemberFunctionId(id) && state === 'closed') closed.add(id);
  }
  return CLOSED_MEMBER_FUNCTION_IDS.map((id) => ({
    id, name: CLOSED_MEMBER_FUNCTION_LABELS[id], route: CLOSED_MEMBER_FUNCTION_ROUTES[id],
    state: closed.has(id) ? 'closed' : 'open',
  }));
}

/** What the member server reports: its own default closes none. */
export function closedMemberFunctionsReport(closed: readonly ClosedMemberFunctionId[] = []): { functions: { id: ClosedMemberFunctionId; state: 'open' | 'closed' }[] } {
  return { functions: CLOSED_MEMBER_FUNCTION_IDS.map((id) => ({ id, state: closed.includes(id) ? 'closed' as const : 'open' as const })) };
}

/** The function the server closed whose address this is, or nothing. */
export function closedMemberFunctionAt(route: string, functions: readonly MemberFunctionAvailability[] | undefined): MemberFunctionAvailability | undefined {
  const found = memberFunctionByRoute(route, functions ?? []);
  return found?.state === 'closed' ? found : undefined;
}

/** The one line for a closed function, in the person's language, and the word of the way back. */
export function closedMemberFunctionWords(item: MemberFunctionAvailability, korean: boolean): { line: string; back: string } {
  return korean ? { line: `${item.name.ko} 기능은 지금 닫혀 있습니다.`, back: '뒤로' } : { line: `${item.name.en} is closed right now.`, back: 'Back' };
}

export function memberFunctionByRoute(route: string, functions: readonly MemberFunctionAvailability[]): MemberFunctionAvailability | undefined {
  const path = route.split(/[?#]/, 1)[0] || '/';
  return functions.find((item) => item.route === path || path.startsWith(`${item.route}/`));
}

/** A function the server closed is left out. Anything else stays. */
const FUNCTION_ALIASES: Readonly<Record<string, ClosedMemberFunctionId>> = {
  'voice-notes': 'voice',
  'atelier-studio': 'atelier',
  canvas: 'free-canvas',
  'design/canvas': 'free-canvas',
};

/** A screen id or a route, including the names the menus already use. */
export function closedMemberFunctionFor(id: string): ClosedMemberFunctionId | undefined {
  if (isClosedMemberFunctionId(id)) return id;
  return FUNCTION_ALIASES[id];
}

export function memberFunctionShown(id: string, functions: readonly MemberFunctionAvailability[] | undefined): boolean {
  const canonical = closedMemberFunctionFor(id);
  if (!canonical) return true;
  return functions?.find((item) => item.id === canonical)?.state !== 'closed';
}
