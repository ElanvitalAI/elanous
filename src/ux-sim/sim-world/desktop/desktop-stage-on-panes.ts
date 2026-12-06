// DESKTOP-STAGE-ON-PANES — SimKit scene driving TerminalPaneGrid (eln · codex · claude panes) from the real copilot
// conductor + daemon door, checking event-driven updates to member badges, speech/handoff bubbles & arrows, organ frame,
// done-when meter, results-shelf artifact chips, Needs-you cards, and captured desktop PNG screenshots.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { createSimWorld, type SimGoal } from '../copilot/copilot-world.js';
import { renderPwa } from './overview-render.js';
import { captureDesktopStagePng } from './desktop-stage-capture.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { runCopilotGoal, type CopilotPorts, type PartRunRequest } from '../../../copilot/graph.js';
import { copilotEventsPath, readCopilotEvents } from '../../../copilot/events.js';
import { copilotEventProblems } from '../../../copilot/event-schema.js';
import { __resetCopilotRunsForTest, COPILOT_RUNS_PATH, handleCopilot, type CopilotRouteDeps } from '../../../nexus/api/copilot-route.js';
import * as tree$ from '../../../../apps/pwa/src/lib/terminal-pane-tree';

const STAGE_GOAL = {
  id: 'stage-on-panes',
  goal: 'Prepare inputs, convert to summary JSON, and write README.md',
  files: { 'input.txt': 'alpha=1\nbeta=2\n' },
  clarify: {
    deliverable: 'Summary JSON and README.md',
    constraints: [],
    questions: [],
    doneWhen: [
      { id: 'c1', kind: 'file', path: 'prep.txt', contains: 'prepared' },
      { id: 'c2', kind: 'file', path: 'convert.py', contains: 'converted' },
      { id: 'c3', kind: 'file', path: 'README.md', contains: 'Summary' },
    ],
  },
  plan: {
    parts: [
      { id: 'p1', title: 'Prepare normalized workspace notes', kind: 'ops', brief: 'Write prep.txt from input.txt.', dependsOn: [], checks: ['c1'] },
      { id: 'p2', title: 'Write conversion script', kind: 'code', brief: 'Write convert.py using prep.txt.', dependsOn: ['p1'], checks: ['c2'] },
      { id: 'p3', title: 'Write operator README', kind: 'doc', brief: 'Write README.md explaining convert.py.', dependsOn: ['p2'], checks: ['c3'] },
    ],
  },
  correct: {
    p1: { 'prep.txt': 'prepared alpha=1 beta=2\n' },
    p2: { 'convert.py': 'print("converted")\n' },
    p3: { 'README.md': '# Summary\nConverted via eln -> codex -> claude.\n' },
  },
  flawed: {},
  judge: {},
} satisfies SimGoal;

function threePaneLayout(policy: tree$.DesktopTerminalLaunchers): tree$.PaneLayout {
  let p = 0;
  let t = 0;
  const mint: tree$.IdMint = { pane: () => `pane-${++p}`, terminal: () => `split-t${++t}` };
  let layout = tree$.initialPaneLayout(mint);
  layout = tree$.chooseLauncher(layout, 'pane-1', 'eln');
  layout = tree$.splitPane(layout, 'pane-1', 'right', mint, policy.panes.maxPanes);
  layout = tree$.chooseLauncher(layout, 'pane-2', 'codex');
  layout = tree$.splitPane(layout, 'pane-2', 'right', mint, policy.panes.maxPanes);
  layout = tree$.chooseLauncher(layout, 'pane-3', 'claude');
  return layout;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-STAGE-ON-PANES',
  title: 'Elan stage UX elements on the terminal-pane grid fed by the copilot event stream',

  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const workRoot = join(ctx.universeRoot, 'work');
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(workRoot, { recursive: true });
    const policy = loadCopilotPolicy();

    const world = createSimWorld(workRoot, STAGE_GOAL, policy, {
      supply: { elanous: 95, codex: 90, claude: 90, agy: 20 },
    });

    let clarifyCalls = 0;
    let releaseP2!: () => void;
    const p2Gate = new Promise<void>((res) => { releaseP2 = res; });
    let p2Started!: () => void;
    const p2StartedPromise = new Promise<void>((res) => { p2Started = res; });

    let pendingAnswer: ((note: string) => void) | null = null;
    const decisionLog: Array<{ card: string; note: string }> = [];

    const ports: CopilotPorts = {
      ...world.ports,
      llm: async (system, user) => {
        if (system.startsWith('You turn a goal') && clarifyCalls++ === 0) {
          return JSON.stringify({
            deliverable: STAGE_GOAL.clarify.deliverable,
            constraints: [],
            doneWhen: STAGE_GOAL.clarify.doneWhen,
            questions: ['Which output layout should the bundle use?'],
          });
        }
        return world.ports.llm(system, user);
      },
      askHuman: (card, onRaised) => new Promise((resolve) => {
        const id = 'card-stage-1';
        onRaised(id);
        pendingAnswer = (note) => {
          decisionLog.push({ card: id, note });
          resolve({ answered: true, card: id, answers: { [card.questions[0] ?? 'q']: note } });
        };
      }),
      runPart: async (req: PartRunRequest, onEvent) => {
        if (req.part.id === 'p2') {
          onEvent({ kind: 'output', stream: 'stdout', text: 'codex writing convert.py' });
          p2Started();
          await p2Gate;
        }
        return world.ports.runPart(req, onEvent);
      },
    };

    const deps: CopilotRouteDeps = {
      authorize: () => true,
      stateRoot,
      modes: () => Object.keys(policy.modes),
      start: async (input, signal) =>
        runCopilotGoal(
          { goal: input.goal, workdir: input.workdir, mode: input.mode },
          ports,
          { stateRoot, runId: input.runId, signal },
        ),
    };

    const answerDoor = async (path: string, method = 'GET', body?: unknown): Promise<unknown> => {
      const mDecide = /^\/v1\/decisions\/([^/]+)\/decide$/.exec(path);
      if (mDecide && method === 'POST') {
        const parsed = (body && typeof body === 'object' ? body : {}) as { choice?: string; note?: string };
        pendingAnswer?.(parsed.note ?? 'use-json');
        pendingAnswer = null;
        return { ok: true, id: decodeURIComponent(mDecide[1]!), status: 'decided' };
      }
      const req = new Request(`http://localhost${path}`, {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
      });
      const res = await handleCopilot(req, deps);
      return await res.json();
    };

    const started = (await answerDoor(
      COPILOT_RUNS_PATH,
      'POST',
      { goal: STAGE_GOAL.goal, dir: world.dir, mode: 'auto' },
    )) as { run: string };
    const startedRunId = started.run;

    const launcherPolicy = tree$.terminalLaunchers();
    const launchers = tree$.unknownLauncherStatuses(launcherPolicy);
    let layout = threePaneLayout(launcherPolicy);
    const FakeTerminal = () => null;

    const page = await renderPwa(
      '../../../../apps/pwa/src/components/terminal/TerminalPaneGrid.tsx',
      'TerminalPaneGrid',
      answerDoor,
      {
        layout,
        onLayout: (next: tree$.PaneLayout) => { layout = next; },
        onSplit: () => {},
        onClose: () => {},
        policy: launcherPolicy,
        launchers,
        sessionId: 'sess-stage-1',
        cwd: world.dir,
        ready: true,
        canSplit: false,
        defaultLauncher: 'codex',
        Terminal: FakeTerminal,
        copilotRunId: startedRunId,
      },
      { url: 'http://localhost/chat' },
    );

    const until = async (what: string, pred: () => boolean) => {
      for (let i = 0; i < 200; i += 1) {
        if (pred()) return;
        await page.act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      }
      throw new Error(`timed out waiting for ${what}`);
    };

    const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
    const check = (name: string, ok: boolean, observed: unknown) => {
      checks.push({ name, ok, observed });
      ctx.recorder.event('desktop.stage_on_panes.check', { name, ok, observed });
    };

    try {
      const doc = page.doc;

      // Phase A: Needs-you card from real clarify -> answered via real decision door
      await until('Needs-you card on pane grid', () => Boolean(doc.querySelector('[data-stage-needs-you]')));
      const needsEl = doc.querySelector('[data-stage-needs-you]')!;
      const raisedCardId = needsEl.getAttribute('data-stage-needs-you') ?? '';
      check('Needs-you card renders on pane grid', Boolean(raisedCardId && raisedCardId !== 'none'), raisedCardId);

      const askInput = doc.querySelector('[data-stage-needs-you] input') as HTMLInputElement;
      await page.act(() => {
        Object.getOwnPropertyDescriptor(page.window.HTMLInputElement.prototype, 'value')!.set!.call(askInput, 'JSON summary + README');
        askInput.dispatchEvent(new page.window.Event('input', { bubbles: true }));
      });
      await page.settle();
      await page.act(() => {
        (doc.querySelector('[data-stage-needs-send]') as HTMLButtonElement).click();
      });
      await until('Needs-you answer decision', () => decisionLog.length === 1);
      check('Needs-you answer routes through /v1/decisions/:card/decide', decisionLog[0]?.card === raisedCardId, decisionLog[0]);

      // Phase B (t0): p1 (eln) finished p1 + prep.txt on shelf (idle until run done), p2 (codex) working + elanous->codex handoff arrow, p3 (claude) standby idle
      await p2StartedPromise;
      await until(
        't0 live mid-run state on pane grid',
        () =>
          Boolean(doc.querySelector('[data-stage-handoff-arrow="elanous->codex"]')) &&
          doc.querySelector('[data-stage-member-badge="elanous"]')?.getAttribute('data-stage-state') === 'idle' &&
          doc.querySelector('[data-stage-member-badge="codex"]')?.getAttribute('data-stage-state') === 'running' &&
          Boolean(doc.querySelector('[data-stage-artifact-chip="prep.txt"]')),
      );
      await page.settle();

      const t0ShotPath = join(ctx.universeRoot, 'desktop-stage-t0.png');
      const t0Shot = await captureDesktopStagePng(doc, t0ShotPath);

      const panesT0 = [...doc.querySelectorAll('[data-terminal-pane]')].map((el) => el.getAttribute('data-terminal-launcher'));
      check('Three panes mounted (eln, codex, claude)', panesT0.join(',') === 'eln,codex,claude', panesT0);
      check('t0 organ frame is live', doc.querySelector('[data-stage-organ-frame]')?.getAttribute('data-organ-state') === 'live', doc.querySelector('[data-stage-organ-frame]')?.getAttribute('data-organ-state'));
      check('t0 eln badge shows ops · native · idle',
        doc.querySelector('[data-stage-member-badge="elanous"]')?.getAttribute('data-stage-role') === 'ops' &&
        doc.querySelector('[data-stage-member-badge="elanous"]')?.getAttribute('data-stage-brain') === 'native' &&
        doc.querySelector('[data-stage-member-badge="elanous"]')?.getAttribute('data-stage-state') === 'idle',
        doc.querySelector('[data-stage-member-badge="elanous"]')?.outerHTML);
      check('t0 codex badge shows code · structured · running',
        doc.querySelector('[data-stage-member-badge="codex"]')?.getAttribute('data-stage-role') === 'code' &&
        doc.querySelector('[data-stage-member-badge="codex"]')?.getAttribute('data-stage-brain') === 'structured' &&
        doc.querySelector('[data-stage-member-badge="codex"]')?.getAttribute('data-stage-state') === 'running',
        doc.querySelector('[data-stage-member-badge="codex"]')?.outerHTML);
      check('t0 claude badge starts idle before p3 handoff',
        doc.querySelector('[data-stage-member-badge="claude"]')?.getAttribute('data-stage-state') === 'idle',
        doc.querySelector('[data-stage-member-badge="claude"]')?.getAttribute('data-stage-state'));
      check('t0 speech/handoff bubble visible on codex pane', Boolean(doc.querySelector('[data-stage-speech-bubble="codex"]')), doc.querySelector('[data-stage-speech-bubble="codex"]')?.textContent);
      check('t0 SVG handoff arrow elanous->codex rendered', Boolean(doc.querySelector('[data-stage-handoff-arrow="elanous->codex"]')), true);
      check('t0 done-when meter at 1 of 3', doc.querySelector('[data-stage-progress-meter]')?.getAttribute('data-progress-done') === '1' && doc.querySelector('[data-elanous-copilot-progress]')?.textContent?.trim() === '1 of 3 checks pass', doc.querySelector('[data-elanous-copilot-progress]')?.textContent);
      check('t0 results shelf shows prep.txt chip', Boolean(doc.querySelector('[data-stage-artifact-chip="prep.txt"]')), true);

      // Phase C (t1): release p2 -> codex finishes, hands off codex->claude, claude finishes p3, verify passes 3/3
      releaseP2();
      await until(
        't1 completed stage state on pane grid',
        () =>
          doc.querySelector('[data-stage-organ-frame]')?.getAttribute('data-organ-state') === 'done' &&
          doc.querySelector('[data-stage-progress-meter]')?.getAttribute('data-progress-done') === '3' &&
          Boolean(doc.querySelector('[data-stage-handoff-arrow="codex->claude"]')) &&
          Boolean(doc.querySelector('[data-stage-artifact-chip="README.md"]')),
      );
      await page.settle();

      const t1ShotPath = join(ctx.universeRoot, 'desktop-stage-t1.png');
      const t1Shot = await captureDesktopStagePng(doc, t1ShotPath);

      check('Needs-you card cleared once answered and run finished', doc.querySelector('[data-stage-needs-you]') === null, true);
      check('t1 all 3 panes updated to done with claude role doc',
        doc.querySelector('[data-stage-member-badge="elanous"]')?.getAttribute('data-stage-state') === 'done' &&
        doc.querySelector('[data-stage-member-badge="codex"]')?.getAttribute('data-stage-state') === 'done' &&
        doc.querySelector('[data-stage-member-badge="claude"]')?.getAttribute('data-stage-role') === 'doc' &&
        doc.querySelector('[data-stage-member-badge="claude"]')?.getAttribute('data-stage-state') === 'done',
        ['elanous', 'codex', 'claude'].map((b) => doc.querySelector(`[data-stage-member-badge="${b}"]`)?.getAttribute('data-stage-state')));
      check('t1 speech bubble visible on claude pane', Boolean(doc.querySelector('[data-stage-speech-bubble="claude"]')), doc.querySelector('[data-stage-speech-bubble="claude"]')?.textContent);
      check('t1 both handoff arrows elanous->codex and codex->claude rendered',
        Boolean(doc.querySelector('[data-stage-handoff-arrow="elanous->codex"]')) &&
        Boolean(doc.querySelector('[data-stage-handoff-arrow="codex->claude"]')),
        [...doc.querySelectorAll('[data-stage-handoff-arrow]')].map((el) => el.getAttribute('data-stage-handoff-arrow')));
      check('t1 done-when meter reads 3 of 3 checks pass', doc.querySelector('[data-elanous-copilot-progress]')?.textContent?.trim() === '3 of 3 checks pass', doc.querySelector('[data-elanous-copilot-progress]')?.textContent);

      const chips = [...doc.querySelectorAll('[data-stage-artifact-chip]')].map((el) => el.getAttribute('data-stage-artifact-chip'));
      check('t1 results shelf has all 3 artifact chips', chips.includes('prep.txt') && chips.includes('convert.py') && chips.includes('README.md'), chips);

      const t0Bytes = readFileSync(t0ShotPath);
      const t1Bytes = readFileSync(t1ShotPath);
      check('t0 and t1 desktop PNG screenshots captured and differ after event updates',
        t0Bytes.subarray(0, 8).equals(PNG_SIG) && t1Bytes.subarray(0, 8).equals(PNG_SIG) &&
        t0Bytes.length > 2000 && t1Bytes.length > 2000 && Buffer.compare(t0Bytes, t1Bytes) !== 0 &&
        (t1Shot.svg.includes('Codex → Claude') || t1Shot.svg.includes('codex → claude')),
        { t0Bytes: t0Bytes.length, t1Bytes: t1Bytes.length });

      const ledgerEvents = readCopilotEvents(copilotEventsPath(stateRoot, startedRunId));
      const schemaBad = ledgerEvents.flatMap((e) => copilotEventProblems(e));
      check('Every copilot ledger event is valid schema v1', ledgerEvents.length >= 12 && schemaBad.length === 0, { count: ledgerEvents.length, schemaBad });

      const failed = checks.find((c) => !c.ok);
      if (failed) return { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` };
      return { ok: true };
    } finally {
      await page.close();
      __resetCopilotRunsForTest();
    }
  },
}];
