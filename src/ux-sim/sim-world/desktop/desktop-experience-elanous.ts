// Done when: Home shows signals, cross-project memory suggestions, active work, and user decisions.
// Done when: One input routes chat, browser, terminal, and project requests with their payloads.
// Done when: Project work updates appear in the live project space.
// Done when: Routine observations need no approval; a real choice produces exactly one decision.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesktopHome } from '../../../nexus/api/desktop-home-route.js';
import { projectStatus } from '../../../../apps/pwa/src/lib/desktop-home.js';
import { observeDesktopHome } from './desktop-home-device.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-EXPERIENCE-ELANOUS',
  title: 'Desktop Home exposes active work and decisions and has a noticed source',
  async run(ctx) {
    const fixturePath = join(ctx.universeRoot, 'desktop-home.json');
    writeFileSync(fixturePath, JSON.stringify({
      elan: { id: 'elan-1', template: 'site', state: 'active', goal: 'Keep the site green', lastTickAt: '2026-12-03T13:59:00.000Z', steps: 1 },
      decision: { id: 'storage', title: 'Choose storage', options: [{ id: 'sqlite', label: 'SQLite' }, { id: 'postgres', label: 'Postgres' }] },
      routine: { id: 'routine', title: 'Continue?', options: [{ id: 'yes', label: 'Approve' }, { id: 'no', label: 'Decline' }] },
      noticed: [
        { id: 'signal-1', title: 'Signal from project Alpha', proposal: 'Signal from project Alpha', category: 'decision', matchedTerms: ['site'], sourceProject: { name: 'Alpha' }, targetProject: { name: 'Alpha', id: 'alpha' }, evidence: { source: 'codex', excerpt: 'Site signal' } },
        { id: 'memory-1', title: 'Memory from project Beta', proposal: 'Memory from project Beta', category: 'decision', matchedTerms: ['site'], sourceProject: { name: 'Beta' }, targetProject: { name: 'Alpha', id: 'alpha' }, evidence: { source: 'codex', excerpt: 'Site memory' } },
      ],
    }));
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
    const response = await handleDesktopHome(new Request('http://localhost/v1/desktop/home'), {
      authorize: () => true,
      listOpenDecisions: async () => [fixture.decision, fixture.routine],
      listElans: () => [fixture.elan],
      stateRoot: ctx.universeRoot,
      listCrossProjectProposals: () => fixture.noticed.map((item: { id: string; title: string; proposal: string; category: string; matchedTerms: string[]; sourceProject: { name: string }; evidence: { source: string; excerpt: string } }) => ({
        ...item, score: 1, createdAt: '2026-12-03T13:59:00.000Z',
        sourceProject: { ...item.sourceProject, key: item.sourceProject.name, path: `/projects/${item.sourceProject.name}` },
        targetProject: { key: 'alpha', name: 'Alpha', path: '/projects/alpha' },
        evidence: { ...item.evidence, projectName: item.sourceProject.name, sessionId: 'session', sessionFile: '/sessions/session', link: 'session' },
      })),
      resolveProjectId: () => 'alpha',
      now: () => new Date('2026-12-03T14:00:00.000Z'),
    });
    const body = await response.json() as { noticed: { source: string | null; items: { id: string }[] }; working: { elans: { items: { id: string }[] } }; needsYou: { items: { id: string }[] } };
    const sessionsPath = join(ctx.universeRoot, 'project-sessions.json');
    writeFileSync(sessionsPath, JSON.stringify([{ projectId: 'alpha', turn: null }]));
    const projectSessions = () => (JSON.parse(readFileSync(sessionsPath, 'utf8')) as { projectId: string; turn: 'running' | 'waiting-for-you' | null }[]).filter(session => session.projectId === 'alpha');
    const idle = projectStatus(projectSessions());
    writeFileSync(sessionsPath, JSON.stringify([{ projectId: 'alpha', turn: 'running' }]));
    const active = projectStatus(projectSessions());
    ctx.recorder.step('project-conversation-status');
    ctx.recorder.event('desktop-project.status', { idle, active });
    if (idle.word !== 'idle' || active.word !== 'working') return { ok: false, diff: 'Project conversation activity did not update its status from idle to working', reason: 'project activity status incorrect' };
    ctx.recorder.step('desktop-home');
    const projectFile = join(ctx.universeRoot, 'project-alpha.json');
    writeFileSync(projectFile, JSON.stringify({ instructions: '', entries: [], totals: { files: 0, chunks: 0, bytes: 0 }, limits: { maxFileBytes: 1000, maxFileLabel: '1 KB', maxInstructionsChars: 1000, topK: 5 }, tasks: [{ id: 'build-alpha', title: 'Build alpha', status: 'pending' }] }));
    const view = await observeDesktopHome(body, projectFile);
    const noticedView = await observeDesktopHome({ ...body, noticed: { source: 'fixture', ok: true, items: fixture.noticed, total: 2 } });
    ctx.recorder.event('desktop-home.observed', { status: response.status, noticed: body.noticed, working: body.working.elans.items, needsYou: body.needsYou.items, sections: view.sections, routes: view.routes, fixtureSections: noticedView.sections, projectBefore: view.projectBefore, projectAfter: view.projectAfter });
    const section = (label: string) => view.sections.find(item => item.label === label)?.text ?? '';
    if (!section('Working now').includes('Keep the site green') || !section('Needs you').includes('Choose storage') || !view.sections.some(item => item.label === 'Noticed across your projects')) return { ok: false, diff: 'Desktop Home did not render the expected sections and fixture content', reason: 'home sections or content missing' };
    if (response.status !== 200) return { ok: false, diff: `Home returned HTTP ${response.status}, expected 200`, reason: 'home request failed' };
    if (!body.working.elans.items.some(item => item.id === 'elan-1')) return { ok: false, diff: 'Home omitted active Elan elan-1', reason: 'home omitted active work' };
    if (body.needsYou.items.length !== 1 || body.needsYou.items[0]?.id !== 'storage') return { ok: false, diff: 'Home did not show exactly the real storage choice', reason: 'home decision filtering incorrect' };
    const chatRoute = view.routes[0]?.route ? new URL(view.routes[0].route, 'http://localhost') : null;
    if (chatRoute?.pathname !== '/app/chat/' || !chatRoute.searchParams.get('homeSend') || chatRoute.searchParams.has('project') || view.routes[0]?.payload !== 'Hello there') return { ok: false, diff: 'Home did not deliver the chat input to chat', reason: 'home chat input delivery incorrect' };
    if (!view.projectBefore?.includes('Build alpha') || !view.projectBefore.includes('pending') || !view.projectAfter?.includes('Build alpha') || !view.projectAfter.includes('complete')) return { ok: false, diff: 'Project Alpha did not display Build alpha changing from pending to complete on the same mounted page', reason: 'project space does not display live task state changes' };
    if (body.noticed.source === null) {
      return { ok: false, diff: 'Home has no source for signals and cross-project memory suggestions', reason: 'home has no signal and cross-project memory suggestion source' };
    }
    if (!body.noticed.items.some(item => item.id === 'signal-1') || !body.noticed.items.some(item => item.id === 'memory-1')) return { ok: false, diff: 'Home omitted the signal or cross-project memory suggestion', reason: 'home omitted noticed fixtures' };
    const noticedText = noticedView.sections.find(item => item.label === 'Noticed across your projects')?.text ?? '';
    if (!noticedText.includes('Signal from project Alpha') || !noticedText.includes('Memory from project Beta')) return { ok: false, diff: 'Home did not render the supplied signal and cross-project memory suggestion', reason: 'home does not render noticed items' };
    if (!view.routes[1]?.route?.includes('browser') || view.routes[1]?.payload !== 'Open https://example.com in the browser') return { ok: false, diff: 'Browser request and payload did not reach a browser destination', reason: 'browser input delivery incorrect' };
    if (view.routes[2]?.route !== '/app/term/' || view.routes[2]?.payload !== 'Run pwd in the terminal') return { ok: false, diff: 'Terminal request and payload did not reach /app/term/', reason: 'terminal input delivery incorrect' };
    if (view.routes[3]?.route !== '/app/chat/?project=alpha' || view.routes[3]?.payload !== 'Work on project alpha') return { ok: false, diff: 'Project request and payload did not reach project alpha', reason: 'project input does not select its project' };
    return { ok: true };
  },
}];
