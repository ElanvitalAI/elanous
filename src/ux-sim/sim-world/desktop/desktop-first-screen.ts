// DESKTOP-FIRST-SCREEN (대표 12-06 15:2x P0 «첫 화면인데 무엇을 해야 할지 모르겠다 · 과거 맥락(브레인)을 보존해서 보여 달라 ·
// 터미널을 그대로 복원해 전체를 보여줘야 하는지도 모르겠다») — sim scene over the REAL policy (graphs/policies/desktop-overview.yaml),
// the REAL daemon routes (src/nexus/api/desktop-overview-route.ts: GET overview judges each pane by its screen · POST pane
// starts / resumes a CLI) and the REAL first-screen rules (src/maturity/desktop-overview.ts continueCards · launchLine).
// Done-when: a new install (nothing yet) = no cards, the one line «What do you want to do?» is the only thing to do.
// Done-when: 5 past sessions + 2 panes waiting for the person (Claude's folder-trust menu · Elanous «Choice [2]:») → the
//            Needs you strip counts 2 (not «Nothing») and the 2 waiting cards come first, then the recent ones; at most
//            per_project per project; the rest fold under «Show N older» (never dropped).
// Done-when: Resume continues the CLI's own last session in that folder (claude --continue · codex resume --last); an Elanous
//            or agy pane that ended starts again; a live pane only takes the focus (nothing restored into a grid by itself).
// Done-when: «What do you want to do?» with Claude Code starts it with the line as its first prompt, shell-quoted.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { handleDesktopOverview, handleDesktopOverviewPane, type DesktopPaneSource } from '../../../nexus/api/desktop-overview-route.js';
import { askLauncherFor, cardForDigit, cardsBesideStrip, continueCards, needsYouStrip, parseDesktopOverviewPolicy, recentProjectId, type OverviewPane } from '../../../maturity/desktop-overview.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const NOW = Date.parse('2026-12-06T06:30:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-FIRST-SCREEN',
  title: 'First screen: one «What do you want to do?» line + «Continue where you left off» (waiting first · Resume keeps the context)',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const policy = parseDesktopOverviewPolicy(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-overview.yaml'), 'utf8')));
    const projects = [{ id: 'p-shop', name: 'shop', primaryFolder: '/w/me/shop' }, { id: 'p-blog', name: 'blog', primaryFolder: '/w/me/blog' }];
    const overview = async (sources: DesktopPaneSource[]): Promise<OverviewPane[]> => {
      const res = await handleDesktopOverview(new Request('http://x/v1/desktop/overview'), {
        authorize: () => true, policy: () => policy, listPanes: () => sources, now: () => NOW,
        paneEvents: () => ({ event: null, children: [] }), listElans: () => [],
      });
      return ((await res.json()) as { panes: OverviewPane[] }).panes;
    };

    // 1 · a new install: nothing yet.
    {
      const panes = await overview([]);
      const { cards, older } = continueCards({ panes, chats: [], projects: [], launcherOf: new Map(), now: NOW }, policy);
      check('new install: no cards, nothing folded — the one line is the only thing to do', { cards: cards.length, older: older.length, ask: policy.firstScreen.askDefault }, { cards: 0, older: 0, ask: 'eln' });
    }

    // 2 · 5 past sessions + 2 panes waiting for the person (the 12-06 screenshot: Claude trust menu · Elanous setup question).
    const sources: DesktopPaneSource[] = [
      { terminalId: 'split-trust', cwd: '/w/me/shop', alive: true, lastOutputAt: NOW - 40 * MIN,
        lines: ['this folder first.', "Claude Code'll be able to read, edit, and execute files here.", 'Security guide', '', '❯ No, exit', '', 'Enter to confirm · Esc to cancel'] },
      { terminalId: 'split-setup', cwd: '/w/me', alive: true, lastOutputAt: NOW - 50 * MIN,
        lines: ['[elanous] Elanous is also running in the background', 'Choose setup: 1) Terminal  2) Web (browser) (recommended)', 'Choice [2]: '] },
      { terminalId: 'split-codex', cwd: '/w/me/shop/api', alive: false, lastOutputAt: NOW - 2 * HOUR, lines: ['codex done: tests green', '$ exit'] },
      { terminalId: 'split-eln-old', cwd: '/w/me/blog', alive: false, lastOutputAt: NOW - 3 * HOUR, lines: ['bye'] },
      { terminalId: 'split-ancient', cwd: '/w/me/blog', alive: false, lastOutputAt: NOW - 10 * 24 * HOUR, lines: ['old work'] },
    ];
    const panes = await overview(sources);
    const strip = needsYouStrip(panes, policy);
    check('Needs you counts the 2 waiting panes (was «Nothing»)', strip.map((p) => `${p.terminalId}:${p.state}`).sort(), ['split-setup:needs-reply', 'split-trust:needs-approval']);
    const chats = [
      { id: 'c-1', title: 'Plan the shop checkout', projectId: 'p-shop', updatedAt: new Date(NOW - 20 * MIN).toISOString() },
      { id: 'c-2', title: 'Blog post draft', projectId: 'p-blog', updatedAt: new Date(NOW - 5 * HOUR).toISOString() },
      { id: 'c-3', title: 'Shop pricing', projectId: 'p-shop', updatedAt: new Date(NOW - 26 * HOUR).toISOString() },
    ];
    const launcherOf = new Map([['split-trust', 'claude'], ['split-setup', 'eln'], ['split-codex', 'codex'], ['split-eln-old', 'eln'], ['split-ancient', 'agy']]);
    const { cards, older } = continueCards({ panes, chats, projects, launcherOf, now: NOW }, policy);
    check('waiting cards first, then the most recent', cards.slice(0, 2).map((c) => `${c.id}:${c.needsYou}`), ['split-trust:true', 'split-setup:true']);
    check('cards in order (≤ per project · within recent hours)', cards.map((c) => `${c.badge}:${c.id}:${c.action}`), [
      'claude:split-trust:focus', 'eln:split-setup:focus', 'chat:c-1:open', 'codex:split-codex:resume', 'eln:split-eln-old:restart', 'chat:c-2:open',
    ]);
    check('folded under «Show N older» (kept): the shop\'s 4th session · the ancient one',
      older.map((c) => `${c.id}:${c.action}`), ['c-3:open', 'split-ancient:restart']);
    {
      // A waiting pane older than recent_hours folds (at the head of «older»); an ended pane whose CLI is unknown offers nothing.
      const oldWait = { ...panes.find((p) => p.terminalId === 'split-trust')!, terminalId: 'split-oldwait', lastOutputAt: NOW - 5 * 24 * HOUR };
      const unknown = { ...panes.find((p) => p.terminalId === 'split-codex')!, terminalId: 'split-unk', lastOutputAt: NOW - 30 * MIN };
      const r = continueCards({ panes: [oldWait, unknown], chats: [], projects, launcherOf: new Map(), now: NOW }, policy);
      check('an old waiting pane and an unknown ended pane fold', { cards: r.cards.map((c) => c.id), older: r.older.map((c) => c.id) }, { cards: [], older: ['split-oldwait', 'split-unk'] });
    }
    {
      // Five panes of one project all waiting: the limits hold for waiting cards too (3 shown, 2 folded — still first in line).
      const many = Array.from({ length: 5 }, (_, i) => ({ ...panes.find((p) => p.terminalId === 'split-trust')!, terminalId: `split-w${i}`, lastOutputAt: NOW - i * MIN }));
      const r = continueCards({ panes: many, chats: [], projects, launcherOf: new Map(), now: NOW }, policy);
      check('waiting cards obey the per-project limit too', { cards: r.cards.length, older: r.older.length, olderWaiting: r.older.every((c) => c.needsYou) }, { cards: policy.firstScreen.perProject, older: 5 - policy.firstScreen.perProject, olderWaiting: true });
    }
    check('nothing restored by itself: every card is one explicit action', cards.every((c) => ['focus', 'resume', 'open', 'restart'].includes(c.action)), true);

    // 2b · DESKTOP-FIRST-SCREEN-2 (§5f): the line starts in the most recent card's project · the cards leave out what the Needs
    //      you strip (right under the line) already shows · 1–9 open a card.
    {
      const beside = cardsBesideStrip(cards, strip);
      check('the line starts in the most recent project; the cards leave out the strip\'s waiting panes; 1–9 open a card', {
        project: recentProjectId(cards), beside: beside.map((c) => c.id), one: cardForDigit(beside, '1')?.id ?? null, ten: cardForDigit(beside, '0'), far: cardForDigit(beside, '9'),
      }, { project: 'p-shop', beside: ['c-1', 'split-codex', 'split-eln-old', 'c-2'], one: 'c-1', ten: null, far: null });
      check('nothing recent → the line starts with no project', recentProjectId([]), null);
      // The newest by time decides, not the waiting-first order; the newest without a project → no project.
      check('the newest card decides the project (a project-less newest → none)', [
        recentProjectId([{ projectId: 'p-old', at: 1 }, { projectId: 'p-new', at: 9 }]), recentProjectId([{ projectId: 'p-old', at: 1 }, { projectId: null, at: 9 }]),
      ], ['p-new', null]);
      const installed = (id: string) => (id === 'claude' ? false : id === 'codex' ? true : undefined);
      check('a not-installed agent never takes the line — Elanous does', [askLauncherFor('claude', installed, 'eln'), askLauncherFor('codex', installed, 'eln'), askLauncherFor('agy', installed, 'eln')], ['eln', 'codex', 'agy']);
    }

    // 3 · Resume / start again / the one line → the daemon types the right command into a new pane.
    {
      const typed: string[] = [];
      const deps = {
        authorize: () => true, policy: () => policy, projectFolder: async (id: string) => projects.find((p) => p.id === id)?.primaryFolder ?? null,
        defaultFolder: () => '/w/me', paneFolder: async (id: string) => sources.find((p) => p.terminalId === id)?.cwd ?? null, spawnPane: async (o: { cwd: string; command: string }) => { typed.push(`${o.cwd} $ ${o.command}`); return `split-n${typed.length}`; },
      };
      const post = (body: unknown) => handleDesktopOverviewPane(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), deps);
      const codexCard = cards.find((c) => c.id === 'split-codex')!;
      await post({ launcher: codexCard.badge, projectId: codexCard.projectId, resume: codexCard.action === 'resume', fromPane: codexCard.id });
      const elnOld = [...cards, ...older].find((c) => c.id === 'split-eln-old')!;
      await post({ launcher: elnOld.badge, projectId: elnOld.projectId, resume: elnOld.action === 'resume', fromPane: elnOld.id });
      const gone = await post({ launcher: 'codex', resume: true, fromPane: 'split-forgotten' });
      const bad = await post({ launcher: 'codex', resume: true, fromPane: '../../etc' });
      check('Resume of a pane whose folder is gone, or a bad pane id, is refused (never another folder)', [gone.status, bad.status, typed.length], [404, 404, 2]);
      await post({ launcher: 'claude', prompt: "Make the checkout's tests pass" });
      check('Resume continues the CLI session in the pane\'s own folder (a subfolder too) · Elanous starts again · the line is Claude\'s first prompt', typed, [
        '/w/me/shop/api $ codex resume --last',
        '/w/me/blog $ eln',
        "/w/me $ claude 'Make the checkout'\\''s tests pass'",
      ]);
    }

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
