import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { runCopilotGoal } from '../../../copilot/graph.js';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { createKnowledgeCard } from '../../../knowledge/kgs/intake.js';
import { KgsSqliteStore } from '../../../knowledge/kgs/sqlite-store.js';
import { addItem } from '../../../release-loop/checklist.js';
import { createSimWorld, type SimGoal } from '../copilot/copilot-world.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const sceneId = 'BROWSER-COEVOLVE';
const repairCell = 'SIM-BROWSER-COEVOLVE-REPAIR';
const artifact = 'selector.txt';
const site = {
  help: 'https://orders.example.test/help',
  title: 'Orders help',
  text: 'April orders are available under /orders/april.',
  orderPath: '/orders/april',
  selector: '#download-orders',
};
const goal = 'Download the April orders';
const siteOrigin = new URL(site.help).origin;

type TabEvent = {
  at: string;
  url: string;
  text: string;
} & (
  | { kind: 'tab.page-read'; title: string }
  | { kind: 'tab.action-failed'; selector: string; run: string }
  | { kind: 'tab.updated'; cell: string }
  | { kind: 'tab.action-succeeded'; run: string }
);

type TabCommand =
  | { kind: 'read'; url: string }
  | { kind: 'download'; url: string; run: string }
  | { kind: 'install'; url: string; selector: string; cell: string };

// Simulated site and tab. The caller only sends inbox commands and sees events.
function fakeTab(events: EventEmitter<{ tab: [TabEvent] }>, now: () => Date, ledger: StepLedger) {
  // Pending playbook seam: look up and install a verified selector for this site.
  const learnedSelectors = new Map<string, string>();
  return async (command: TabCommand) => {
    if (command.kind === 'read') {
      if (command.url !== site.help) throw new Error('Unknown help page');
      events.emit('tab', {
        kind: 'tab.page-read', at: now().toISOString(), url: command.url, title: site.title, text: site.text,
      });
      return;
    }
    const url = new URL(command.url);
    if (command.kind === 'install') {
      learnedSelectors.set(url.origin, command.selector);
      events.emit('tab', {
        kind: 'tab.updated', at: now().toISOString(), url: command.url, cell: command.cell,
        text: `Installed verified selector ${command.selector}`,
      });
      return;
    }
    const selector = learnedSelectors.get(url.origin) ?? '#export-orders';
    const knownPage = url.origin === siteOrigin && url.pathname === site.orderPath;
    const ok = knownPage && selector === site.selector;
    const result = ok ? 'Downloaded April orders'
      : knownPage ? `No match for ${selector}. Available download control: ${site.selector}`
      : 'Unknown orders page';
    const receipt = ledger.record({
      surface: 'desktop', kind: 'act', action: 'click', run: command.run, url: command.url,
      title: 'April orders', input: selector, status: ok ? 'ok' : 'failed', ms: 0,
      result,
    });
    events.emit('tab', ok
      ? { kind: 'tab.action-succeeded', at: receipt.at, url: receipt.url, text: receipt.result, run: receipt.run }
      : { kind: 'tab.action-failed', at: receipt.at, url: receipt.url, text: receipt.result, run: receipt.run, selector });
  };
}

function openRepairCell(root: string, evidence: string): void {
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  try {
    const board = addItem('9.9.9', { id: repairCell, title: 'Repair the browser download action', body: evidence });
    if (!board.items.some(item => item.id === repairCell && item.status === 'yellow')) {
      throw new Error('Repair cell was not opened');
    }
  } finally {
    if (previous) setElanousConfigDir(previous, source);
    else resetElanousConfigDir();
  }
}

async function buildFix(root: string, failure: Extract<TabEvent, { kind: 'tab.action-failed' }>) {
  const repair = 'Repair the download action using the browser failure receipt';
  const candidate = /Available download control: (#[\w-]+)$/.exec(failure.text)?.[1];
  if (!candidate) throw new Error('Browser failure contains no actionable control');
  const fixture: SimGoal = {
    id: repairCell, goal: repair, files: { 'failure.txt': failure.text },
    clarify: { deliverable: artifact, constraints: [], questions: [],
      doneWhen: [{ id: 'selector', kind: 'file', path: artifact, contains: site.selector }] },
    plan: { parts: [{ id: 'repair', title: repair, kind: 'code', brief: 'Write the replacement selector from failure.txt.',
      dependsOn: [], checks: ['selector'] }] },
    judge: {}, correct: { repair: { [artifact]: candidate } }, flawed: {},
  };
  const world = createSimWorld(root, fixture, loadCopilotPolicy());
  const outcome = await runCopilotGoal({ goal: repair, workdir: world.dir, mode: 'elanous' }, world.ports,
    { stateRoot: root, runId: repairCell });
  if (outcome.terminal !== 'done' || outcome.humanAsks !== 0 || world.runParts.length !== 1 || world.cards.length !== 0) {
    throw new Error(`Self-build did not verify an autonomous repair: ${outcome.summary}`);
  }
  return readFileSync(join(world.dir, artifact), 'utf8').trim();
}

async function runScene({ universeRoot, recorder }: SimWorldScenarioContext) {
  let time = Date.parse('2026-12-07T00:00:00Z');
  const now = () => new Date(time += 1000);
  const events = new EventEmitter<{ tab: [TabEvent] }>();
  const facts = new KgsSqliteStore(join(universeRoot, 'browser-facts.sqlite'));
  const ledger = new StepLedger(universeRoot, parseWorldPolicy(), now);
  const inbox = fakeTab(events, now, ledger);
  let recovery: Promise<void> | undefined;

  // Three faces: browser receipts and the Learned timeline show what happened.
  // Only a failed receipt opens repair work. A verified build may update the tab;
  // an unsuccessful build leaves the cell open and the scene reports the failure.
  events.on('tab', event => {
    if (event.kind === 'tab.page-read') {
      facts.writeCard(createKnowledgeCard({
        id: 'orders-help', title: event.title, body: event.text, nature: 'fact', kind: 'note',
        source: { kind: 'external', url: event.url }, now: Date.parse(event.at),
      }));
    }
    if (event.kind === 'tab.action-failed' && new URL(event.url).origin === siteOrigin) {
      if (recovery) return;
      openRepairCell(universeRoot, event.text);
      recorder.event('browser.cell-opened', { cell: repairCell, run: event.run, at: now().toISOString() });
      recovery = buildFix(universeRoot, event).then(selector =>
        inbox({ kind: 'install', selector, cell: repairCell, url: event.url }),
      );
    }
  });

  events.on('tab', event => {
    const { kind, ...detail } = event;
    recorder.event(kind, detail);
    const labels = {
      'tab.page-read': 'Fact learned',
      'tab.action-failed': 'Action failed',
      'tab.updated': 'Fix installed',
      'tab.action-succeeded': 'Action succeeded',
    };
    recorder.event('browser.learned', { label: labels[kind], ...detail });
  });

  try {
    recorder.step('Read the order help page');
    await inbox({ kind: 'read', url: site.help });
    const otherSite = new URL(site.orderPath, site.help);
    otherSite.hostname = `other.${otherSite.hostname}`;
    await inbox({ kind: 'download', url: otherSite.href, run: 'other-before' });

    // The same Elan goal is run twice. Its destination comes from recall both times.
    async function runElan(run: string) {
      const [hit] = facts.search({ text: goal.split(' ').slice(-2).join(' AND '), nature: 'fact' });
      const path = hit?.card.body.match(/(\/orders\/[\w-]+)/)?.[1];
      const source = hit?.card.source;
      if (!path || source?.kind !== 'external' || !source.url) throw new Error('Elan could not recall the destination');
      const url = new URL(path, source.url).href;
      recorder.event('elan.fact-used', { run, goal, url, source: source.url, at: now().toISOString() });
      await inbox({ kind: 'download', url, run });
    }

    recorder.step('Run the Elan and recover from the failed action');
    await runElan('first');
    if (!recovery) throw new Error('Failed action did not open repair work');
    await recovery;

    recorder.step('Run the same Elan again');
    await runElan('next');
    recorder.step('Check the same path on another origin after the repair');
    await inbox({ kind: 'download', url: otherSite.href, run: 'other-after' });
    const [first] = ledger.list({ run: 'first' });
    const [next] = ledger.list({ run: 'next' });
    if (first?.status !== 'failed' || next?.status !== 'ok' || first.url !== next.url || first.input === next.input) {
      throw new Error('Expected a failed action and a successful next run at the same destination with a repaired selector');
    }
    const [otherBefore] = ledger.list({ run: 'other-before' });
    const [otherAfter] = ledger.list({ run: 'other-after' });
    if (otherBefore?.status !== 'failed' || otherAfter?.status !== 'failed' ||
        otherBefore.input !== otherAfter.input || otherBefore.result !== otherAfter.result) {
      throw new Error('Expected the other origin to keep the same failed download behavior after the repair');
    }
  } finally {
    events.removeAllListeners();
    facts.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: sceneId,
  title: 'Read a page, repair a failed browser action, and see what Elanous learned',
  async run(ctx) {
    try {
      await runScene(ctx);
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    }
  },
}];
