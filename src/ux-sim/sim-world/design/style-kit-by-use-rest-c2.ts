import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { createDesignBoardDevice } from '../../../graph-runner/genjob-design-device.js';
import { DEFAULT_DESIGN_THEME } from '../../../graph-runner/genjob-design-provider.js';
import type { SimWorldScenario } from '../types.js';
import { createDirector } from '../../../kit/atelier-storyboard/director.js';
import { shots } from '../../../kit/atelier-storyboard/shotlist.js';
import { initial, templateDirector } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-model.js';
import { connection, refresh } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-engines.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STYLE-KIT-BY-USE-REST-C2',
  title: 'Only confirmed style guides reach design instructions',
  async run(ctx) {
    const root = join(ctx.universeRoot, `guides-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const instructions: string[] = [];
    let id = 0;
    const deps = {
      resolveRepository: () => ({ repoRoot: root, repoSource: 'config' as const }),
      authenticateGuideMember: async (req: Request) => { if (req.headers.get('x-sim-member') !== 'member-1') throw new Error('not signed in'); return 'member-1'; },
      newId: () => `board-${++id}`, now: () => '2026-12-23T00:00:00.000Z',
      ask: async (system: string) => {
        instructions.push(system);
        return JSON.stringify({ steps: [
          { title: 'One', elements: [{ kind: 'text', text: 'First' }] },
          { title: 'Two', elements: [{ kind: 'button', text: 'Next' }] },
          { title: 'Three', elements: [{ kind: 'text', text: 'Done' }] },
        ] });
      },
    };
    const post = async (body: object, signedIn = false, repoRoot = root) => {
      const url = new URL('http://localhost/v1/design/boards');
      const response = await handleDesignBoards(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(signedIn ? { 'x-sim-member': 'member-1' } : {}) }, body: JSON.stringify(body) }), url.pathname, { ...deps, resolveRepository: () => ({ repoRoot, repoSource: 'config' as const }) });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    // Interrupt an actual API request after the outside filesystem wrote only three bytes.
    const raceRoot = join(ctx.universeRoot, `interrupted-${ctx.seed}`);
    mkdirSync(raceRoot, { recursive: true });
    const apiUrl = new URL('../../../nexus/api/design-boards.ts', import.meta.url).href;
    const crash = async (body: object) => {
      const code = `import { mock } from 'bun:test';
        const fs = await import('node:fs'); const write = fs.writeFileSync;
        mock.module('node:fs', () => ({ ...fs, writeFileSync(path, data, options) {
          write(path, String(data).slice(0, 3), options); process.exit(73);
        }}));
        const { handleDesignBoards } = await import(${JSON.stringify(apiUrl)});
        const path = '/v1/design/boards';
        await handleDesignBoards(new Request('http://localhost' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }), path,
          { resolveRepository: () => ({ repoRoot: ${JSON.stringify(raceRoot)}, repoSource: 'config' }), authenticateGuideMember: async () => 'member-1' });`;
      return await Bun.spawn([process.execPath, '-e', code], { stdout: 'ignore', stderr: 'ignore' }).exited;
    };
    const saveBody = { action: 'save-style-guide', use: 'newsletter', text: 'Use a bright coral border.' };
    const saveCrash = await crash(saveBody);
    const recovered = await post(saveBody, false, raceRoot);
    const raceRef = { use: 'newsletter', hash: '960f96df247cad89f693cf20c1fd602449f4b060ddc263b3a0ea86a9a5da3fec' };
    const confirmCrash = await crash({ action: 'confirm-style-guide', ...raceRef });
    const beforeRecovery = await post({ action: 'list-style-guides', use: 'newsletter' }, false, raceRoot);
    const retryConfirm = await post({ action: 'confirm-style-guide', ...raceRef }, true, raceRoot);
    const afterRecovery = await post({ action: 'list-style-guides', use: 'newsletter' }, false, raceRoot);
    const saved = await post({ action: 'save-style-guide', use: 'newsletter', text: 'Use a bright coral border.' });
    const hash = saved.body.hash;
    if (typeof hash !== 'string') return { ok: false, reason: 'guide draft was not saved', diff: `expected a guide hash; received ${JSON.stringify(saved)}` };
    const ref = { use: 'newsletter', hash };
    const draftBoard = await post({ action: 'from-prompt', prompt: 'Make a booking flow', device: 'web', styleGuide: ref });
    const graphInstructions: string[] = [];
    const device = createDesignBoardDevice({ root, ask: async (system) => {
      graphInstructions.push(system);
      return JSON.stringify({ steps: [
        { title: 'One', elements: [{ kind: 'text', text: 'First' }] },
        { title: 'Two', elements: [{ kind: 'button', text: 'Next' }] },
        { title: 'Three', elements: [{ kind: 'text', text: 'Done' }] },
      ] });
    } });
    const graphJob = await device.submit({ kind: 'screen', ask: 'Make a booking flow', theme: DEFAULT_DESIGN_THEME, defaultTheme: true });
    let graphState = await device.poll(graphJob.jobId);
    for (let i = 0; graphState.state === 'running' && i < 30; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
      graphState = await device.poll(graphJob.jobId);
    }
    // Drive the actual Atelier director and paid-provider adapter with outside devices faked.
    // The unconfirmed guide is already present in this universe before either call.
    const atelierPrompts: string[] = [];
    const state = initial('en');
    Object.assign(state.brief, { goal: 'A product launch', photo: 'product.png' });
    const director = createDirector({ brain: async (prompt) => {
      atelierPrompts.push(prompt);
      return { status: 'failed' };
    }, fallback: templateDirector });
    const directed = await director.direct(state.brief, [{ provider: 'higgsfield', source: 'subscription', rate: null }], new AbortController().signal);
    if (directed.status === 'cancelled') return { ok: false, reason: 'atelier director cancelled', diff: 'expected a storyboard; director was cancelled' };
    state.board = directed.board;
    const videoRoot = join(ctx.universeRoot, `atelier-${ctx.seed}`);
    mkdirSync(videoRoot, { recursive: true });
    const engines = connection(undefined, {
      spawnCli: async () => ({ code: 0, stdout: JSON.stringify({ email: 'fixture@example.invalid', subscription_plan_type: 'fixture', credits: 7 }) }),
      engine: (_source, out) => ({ kind: 'subscription', durations: [4, 5, 10, 15], imageToVideo: async ({ prompt }) => {
        atelierPrompts.push(prompt);
        const output = join(out, 'take.mp4');
        writeFileSync(output, 'synthetic video');
        return { ok: true as const, output };
      } }),
    });
    refresh(state, await engines.detect('en', join(videoRoot, 'seats')), true);
    const video = await engines.runner(videoRoot, state.brief)(shots(state.board)[0]!, new Blob(['photo']), new AbortController().signal, '');
    const refused = await post({ action: 'confirm-style-guide', ...ref });
    const reviewed = await post({ action: 'read-style-guide', ...ref });
    const confirmed = await post({ action: 'confirm-style-guide', ...ref }, true);
    const finalBoard = await post({ action: 'from-prompt', prompt: 'Make a booking flow', device: 'web', styleGuide: ref });
    const other = await post({ action: 'save-style-guide', use: 'newsletter', text: 'Never include the purple elephant.' });
    const otherBoard = await post({ action: 'from-prompt', prompt: 'Make a booking flow', device: 'web', styleGuide: { use: 'newsletter', hash: other.body.hash } });
    const poster = await post({ action: 'save-style-guide', use: 'poster', text: 'Use a blue border.' });
    const posterConfirm = await post({ action: 'confirm-style-guide', use: 'poster', hash: poster.body.hash }, true);
    const newsletterList = await post({ action: 'list-style-guides', use: 'newsletter' });
    const posterList = await post({ action: 'list-style-guides', use: 'poster' });
    const emptyList = await post({ action: 'list-style-guides', use: 'unknown' });
    writeFileSync(join(root, '.elanous', 'design', 'style-guides', `newsletter.${hash}.txt`), 'Tampered guide');
    const corruptBoard = await post({ action: 'from-prompt', prompt: 'Make a booking flow', device: 'web', styleGuide: ref });
    const corruptSave = await post({ action: 'save-style-guide', use: 'newsletter', text: 'Use a bright coral border.' });
    const corruptList = await post({ action: 'list-style-guides', use: 'newsletter' });
    const checks = {
      C1: instructions.length === 3 && !instructions[0]!.includes('Use a bright coral border.') && instructions[1]!.includes('Use a bright coral border.') && !instructions[2]!.includes('Never include the purple elephant.') && graphInstructions.length === 1 && !graphInstructions[0]!.includes('Use a bright coral border.'),
      E1: draftBoard.status === 201 && finalBoard.status === 201 && otherBoard.status === 201 && graphState.state === 'done' && posterConfirm.status === 200 && newsletterList.status === 200 && JSON.stringify(newsletterList.body.guides) === '[{"hash":"960f96df247cad89f693cf20c1fd602449f4b060ddc263b3a0ea86a9a5da3fec","text":"Use a bright coral border."}]' && posterList.status === 200 && JSON.stringify(posterList.body.guides) === '[{"hash":"607fcc2098475296a036d790f3c549ba2e42d48d26b2ffca07a3f8cad759c498","text":"Use a blue border."}]' && emptyList.status === 200 && JSON.stringify(emptyList.body.guides) === '[]',
      U1: saved.status === 200 && refused.status === 401 && reviewed.body.text === 'Use a bright coral border.' && confirmed.status === 200 && instructions.length === 3,
      atelier: directed.status === 'fallback' && 'file' in video && atelierPrompts.length === 2 && atelierPrompts.every(prompt => !prompt.includes('Use a bright coral border.')),
      corrupt: corruptBoard.status === 400 && corruptBoard.body.reason === 'guide-unavailable' && corruptSave.status === 400 && corruptList.status === 400 && corruptList.body.reason === 'guide-unavailable' && instructions.length === 3,
      recovery: saveCrash === 73 && recovered.status === 200 && recovered.body.hash === '960f96df247cad89f693cf20c1fd602449f4b060ddc263b3a0ea86a9a5da3fec' && confirmCrash === 73 && beforeRecovery.status === 200 && JSON.stringify(beforeRecovery.body.guides) === '[]' && retryConfirm.status === 200 && JSON.stringify(afterRecovery.body.guides) === '[{"hash":"960f96df247cad89f693cf20c1fd602449f4b060ddc263b3a0ea86a9a5da3fec","text":"Use a bright coral border."}]',
    };
    ctx.recorder.event('style-guide-checks', checks);
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([key]) => key);
    return failed.length ? { ok: false, reason: `failed: ${failed.join(', ')}`, diff: JSON.stringify({ checks, saved, confirmed, draftBoard, finalBoard, otherBoard }) } : { ok: true };
  },
}];
