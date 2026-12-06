export type Maturity = 'stable' | 'beta' | 'tool' | 'ops' | 'broken' | 'system';
export type Surface = 'pwa' | 'desktop' | 'ios' | 'android' | 'tui' | 'cli' | 'telegram' | 'discord' | 'acp';
export type Role = 'owner' | 'contributor' | 'general';

type SurfaceMaturity = { pwa: Maturity } & Partial<Record<Exclude<Surface, 'pwa'>, Maturity>>;

/** App Router pages, including the generated 404. */
export const FEATURE_MATURITY = {
  pwaRoute: {
    '/': { pwa: 'stable' },
    '/404': { pwa: 'stable' },
    '/setup': { pwa: 'stable' },
    '/setup/done': { pwa: 'stable' },
    '/chat': { pwa: 'stable' },
    '/board': { pwa: 'stable' },
    '/member/invite': { pwa: 'stable' },
    '/signup': { pwa: 'stable' },
    '/signup/complete': { pwa: 'stable' },
    '/space/admin': { pwa: 'beta' },
    '/voice-notes': { pwa: 'beta' },
    '/scraps': { pwa: 'beta' },
    '/intake': { pwa: 'beta' },
    '/share/received': { pwa: 'stable' },
    '/term': { pwa: 'stable' },
    '/agents': { pwa: 'beta' },
    '/live-run': { pwa: 'beta' },
    '/live-run/adaptive': { pwa: 'beta' },
    '/settings': { pwa: 'beta' },
    '/credentials': { pwa: 'system' },
    '/credentials/register': { pwa: 'system' },
    '/credentials/register/claim': { pwa: 'system' },
    '/editor': { pwa: 'stable' },
    '/vault': { pwa: 'beta' },
    '/apps': { pwa: 'beta' },
    '/apps/report': { pwa: 'stable' },
    '/space': { pwa: 'beta', desktop: 'stable' },
    '/space/market': { pwa: 'beta' },
    '/space/market/publish': { pwa: 'beta' },
    '/space/bucket': { pwa: 'beta' },
    '/rooms': { pwa: 'stable' },
    // DESKTOP-WORK-CANVAS (0.4.5 P0): the Work view — Home «Working now» Watch opens it.
    '/work': { pwa: 'stable' },
    // DESKTOP-PROJECT-KNOWLEDGE (0.4.4): per-project instructions + knowledge files — a desktop menu item.
    '/project': { pwa: 'stable' },
    // DESKTOP-HOME-FIRST-SCREEN (0.4.5 P0): the desktop window opens here; a browser tab keeps /chat.
    '/home': { pwa: 'stable' },
    // DESKTOP-COPILOT-VIEW (0.4.5 P0): one goal → the conductor drives the bodies to done · on the desktop rail and ⌘6 (대표 12-04 10:53).
    '/copilot': { pwa: 'stable' },
    // DESKTOP-UTILITIES-MENU (0.4.5 P0): one utility of graphs/policies/desktop-utilities.yaml (/utility?id=).
    '/utility': { pwa: 'stable' },
    // DESKTOP-NOTE-MARKDOWN-PREVIEW (0.4.5 P0): one Markdown note of a local folder, rendered — the desktop Files preview embeds it.
    '/note-view': { pwa: 'stable' },
    // DESKTOP-OVERVIEW-GRID (0.4.5 P0): the desktop window opens here — every pane and chat across projects.
    '/overview': { pwa: 'stable' },
    '/design-check': { pwa: 'tool' },
    '/ops/release': { pwa: 'ops' },
  },
  // Canonical CLI command names only; aliases inherit their command's grade.
  cliRoot: {
    turn: 'beta', pulse: 'beta', brain: 'beta', grant: 'beta', phase: 'beta', risk: 'beta', coach: 'beta', op: 'beta', preview: 'beta', pty: 'beta', pane: 'beta', side: 'beta', input: 'beta', pr: 'beta', repo: 'beta', role: 'beta', machine: 'beta', image: 'beta', 'agent-env': 'beta', catalog: 'beta', app: 'beta', api: 'beta',
    where: 'stable', bench: 'beta', shadow: 'beta', llm: 'beta', storage: 'beta', leader: 'beta',
    pod: 'beta', browser: 'beta', questions: 'beta', usage: 'stable', runs: 'beta', live: 'beta',
    research: 'beta', release: 'beta', rfc: 'beta', know: 'beta', life: 'beta', freeze: 'beta', incident: 'beta', herdr: 'beta', flow: 'beta', seat: 'beta', hq: 'beta', steward: 'beta', work: 'beta', fed: 'beta', pipeline: 'beta', qa: 'beta', hold: 'beta', coord: 'beta', context: 'beta', 'model-watch': 'beta', watch: 'beta', room: 'beta', artifacts: 'beta', organs: 'beta', world: 'beta', signal: 'beta', route: 'beta', job: 'beta', hand: 'beta', alloc: 'beta', policy: 'beta', doctor: 'stable',
    control: 'beta', resources: 'beta', train: 'beta', hooks: 'beta', setup: 'stable', start: 'stable',
    grounding: 'beta', graph: 'beta', def: 'beta', loop: 'stable', land: 'beta', resource: 'beta', card: 'stable', 'launch-head': 'beta',
    a2a: 'beta', plugin: 'stable', make: 'beta', skills: 'beta', connect: 'beta', import: 'beta',
    persona: 'beta', team: 'beta', 'team-set': 'beta', market: 'beta', directive: 'stable', connector: 'beta', storyboard: 'beta',
    python: 'beta', 'self-update': 'stable', rail: 'beta', 'measure-fabric-arc-ab': 'beta', mcp: 'beta',
    relay: 'beta', 'telegram-test': 'beta', telegram: 'beta', 'discord-test': 'beta', bootstrap: 'stable',
    sync: 'beta', status: 'beta', git: 'beta', gh: 'beta', repro: 'system',
    theme: 'beta', history: 'beta', inspect: 'beta', memory: 'beta', 'memory-backfill': 'beta',
    decide: 'beta', 'ax-screen': 'beta', 'decide-recipe': 'beta', signals: 'beta',
    loops: 'beta', buzz: 'beta', harness: 'stable', self: 'beta', factcheck: 'beta',
    provider: 'stable', 'provider:set': 'beta', 'provider:restore': 'beta',
    'provider:rotate': 'beta', 'provider:use': 'beta', 'status-bar': 'beta', statusline: 'beta',
    schedule: 'beta', guardian: 'beta', review: 'beta', res: 'beta', intake: 'beta', logs: 'stable', retro: 'beta', ad: 'beta', docs: 'beta', secret: 'beta',
    decisions: 'beta', directives: 'beta', claims: 'beta', lesson: 'beta', fleet: 'beta', copilot: 'beta', hosts: 'beta', body: 'beta', org: 'beta', rnr: 'beta', federation: 'beta', recipe: 'beta', bus: 'beta', proxy: 'beta', ops: 'stable', outputs: 'beta', publish: 'beta', cred: 'beta', credentials: 'beta',
    env: 'beta', 'agent-mission': 'beta', mission: 'beta', dev: 'beta', keys: 'beta', finance: 'beta',
    config: 'stable', tasks: 'stable', brief: 'beta', 'burst-board': 'beta', 'workers-board': 'beta', demo: 'beta', orchestrate: 'beta', notify: 'beta', away: 'beta', labels: 'beta', msg: 'beta', autopilot: 'beta', announce: 'beta', commitment: 'beta', ask: 'stable', do: 'beta', q: 'beta', 'shell-init': 'beta',
    onboarding: 'beta', login: 'stable', session: 'beta', chat: 'stable', repl: 'stable',
    agent: 'stable', elan: 'beta', registry: 'beta', tier: 'stable', local: 'beta', scheduler: 'beta',
    attach: 'beta', wf: 'beta', nexus: 'stable', phone: 'beta', token: 'beta', member: 'beta', members: 'beta',
    acp: 'beta', voice: 'beta', sim: 'beta', tui: 'system',
    'run-detached': 'system', dogfood: 'system', run: 'system',
  },
  // Canonical names only; aliases inherit their command's grade at lookup.
  // Count: bun -e "import('./src/maturity/feature-maturity.ts').then(m=>console.log(Object.keys(m.FEATURE_MATURITY.tuiSlash).length))" (= SLASH_COMMANDS canonical names).
  tuiSlash: {
    help: 'stable',
    resume: 'stable',
    model: 'stable',
    clear: 'stable',
    status: 'stable',
    now: 'beta', // CTX2 «지금 무엇이 돌고 있나» (#23379)
    wish: 'beta',
    remaining: 'stable',
    setup: 'stable',
    quit: 'stable',
    'run-skill': 'stable',
    ad: 'beta',
    design: 'beta',
    decide: 'beta',
    provider: 'stable',
    reasoning: 'stable',
    local: 'tool',
    session: 'stable',
    fork: 'stable',
    rewind: 'stable',
    'resume-turn': 'beta',
    context: 'stable',
    paste: 'stable',
    sync: 'tool',
    plugin: 'tool',
    widget: 'tool',
    log: 'tool',
    loops: 'beta',
    board: 'beta',
    persona: 'beta', // G3 b — 대화별 페르소나(GOAL-BENCH B7 #23836)
    memory: 'beta',
    export: 'stable',
    delta: 'tool',
    theme: 'stable',
    debug: 'tool',
    'api-allow': 'tool',
    prompt: 'beta',
    history: 'stable',
    research: 'beta',
    harness: 'ops',
    plan: 'beta',
    chat: 'stable',
    dashboard: 'stable',
    telegram: 'ops',
    tablet: 'ops',
    surface: 'ops',
    term: 'tool',
    side: 'tool',
    claude: 'tool',
    codex: 'tool',
    gemini: 'tool',
    acp: 'beta',
    conv: 'beta',
    handoff: 'ops',
    'agent-room': 'ops',
    showroom: 'ops',
    reply: 'ops',
    capture: 'ops',
    inject: 'ops',
    relay: 'ops',
    lane: 'ops',
    control: 'ops',
    default: 'ops',
    qc: 'ops',
    directive: 'ops',
  },
  telegramCommand: {
    help: 'stable', status: 'stable', new: 'stable', clear: 'stable', reset: 'stable',
    ping: 'stable', provider: 'stable', sessions: 'stable', fork: 'stable', resume: 'stable',
    decisions: 'stable', work: 'stable', cancel: 'stable',
    skills: 'beta', skill: 'beta', digest: 'beta', intake: 'beta', ad: 'beta',
    taste: 'beta', attach: 'beta', detach: 'beta', now: 'beta', loops: 'beta', runs: 'beta', board: 'beta', release: 'beta', away: 'beta', project: 'beta', wish: 'beta',
    brain: 'tool', cc: 'tool', cdx: 'tool', local: 'tool',
    harness: 'ops',
    // Existing commands outside the CXO four-grade menu list are owner-only.
    cc_clear: 'system', coo: 'system', cto: 'system', cmo: 'system', cxo: 'system',
    bots: 'system', bot: 'system', screen: 'system', chart: 'system', routines: 'system', botsay: 'system',
  },
  discordCommand: {
    status: 'stable', sessions: 'stable', new: 'stable', fork: 'stable',
    persona: 'beta', poll: 'beta', attach: 'beta', now: 'beta', loops: 'beta',
    brain: 'tool', cc: 'tool', cdx: 'tool',
    relay: 'ops', showroom: 'ops', bots: 'ops', bot: 'ops', screen: 'ops', chart: 'ops',
    routines: 'ops', botsay: 'ops', 'voice-join': 'ops', 'voice-leave': 'ops', 'voice-status': 'ops',
  },
} as const satisfies { pwaRoute: Record<string, SurfaceMaturity>; cliRoot: Record<string, Maturity>; tuiSlash: Record<string, Maturity>; telegramCommand: Record<string, Maturity>; discordCommand: Record<string, Maturity> };

/** Unregistered routes and surfaces are not implicitly mature. Desktop shares the PWA implementation. */
export function maturityOn(route: string, surface: Surface): Maturity | undefined {
  if (!Object.prototype.hasOwnProperty.call(FEATURE_MATURITY.pwaRoute, route)) return undefined;
  const grades: SurfaceMaturity = FEATURE_MATURITY.pwaRoute[route as keyof typeof FEATURE_MATURITY.pwaRoute];
  return grades[surface] ?? (surface === 'desktop' ? grades.pwa : undefined);
}

export function visibleOn(route: string, surface: Surface, role: Role): boolean {
  const maturity = maturityOn(route, surface);
  if (!maturity) return false;
  if (role === 'owner') return true;
  if (maturity === 'system') return false;
  if (route === '/settings') return true;
  return maturity === 'stable' || (role === 'contributor' && (maturity === 'beta' || maturity === 'tool'));
}
