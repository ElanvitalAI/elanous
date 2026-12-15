import { openClaudeStreamWorkerSession, openCodexWorkerSession, type WorkerSessionEvent } from '../../../agent-mission/cli-worker-session.js';
import { isDeepStrictEqual } from 'node:util';
import { openCliWorkerTab } from '../../../els/cli-worker-tab.js';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal, type SpaceJournal } from '../../../els/space.js';
import { tabBadge, type TabBadge } from '../../../els/tab-badge.js';
import { createUnifiedWorkerRegistry, type WorkerCompletionEvent } from '../../../els/worker-registry.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createShellRegistry } from '../../../shell-runner/registry.js';
import { createShellWorkerSessionBridge } from '../../../shell-runner/shell-worker-session.js';
import { makeSimShellHandle } from '../supervisors/shell-worker-session.js';
import type { WorkerState } from '../../../nexus/worker-registry/types.js';
import type { MessageEnvelope } from '../../../worker/contract.js';
import type { SimWorldScenario } from '../types.js';
import { createFakeClaudeStream, createFakeCodexAppServer } from './cli-worker-devices.js';

export interface CliWorkerParityEvidence {
  readonly engine: 'codex' | 'claude';
  readonly tabs: number;
  readonly registrations: number;
  readonly approval: string[];
  readonly approvalBadge: TabBadge;
  readonly cli: WorkerTerminalEvidence;
  readonly shell: WorkerTerminalEvidence;
}

interface WorkerTerminalEvidence {
  readonly doneBadge: TabBadge;
  readonly stopBadge: TabBadge;
  readonly stopAccepted: boolean;
  readonly doneEvents: string[][];
  readonly stopEvents: string[][];
}

function paneBadge(journal: SpaceJournal, paneId: string): TabBadge {
  const pane = journal.panes.find(row => row.id === paneId);
  if (!pane) throw new Error('worker pane missing');
  return tabBadge(pane, 0);
}

function terminalEventShapes(store: WorkerRegistryStore, workerId: string, state: WorkerState): string[][] {
  return store.eventsSince(0)
    .filter(event => event.workerId === workerId && event.type === 'state' && event.toState === state)
    .map(event => Object.keys(event).sort());
}

async function until(check: () => boolean) {
  for (let i = 0; i < 2000; i++) { if (check()) return; await new Promise(resolve => setImmediate(resolve)); }
  throw new Error('stream timeout');
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKER-CLI-APPROVAL',
  title: 'fake CLI approval, delivery, completion and shell-shaped registry events',
  async run(ctx) {
    for (const engine of ['codex', 'claude'] as const) {
      const secret = `fake-credential-${ctx.seed}-${engine}`;
      const fake = engine === 'codex' ? createFakeCodexAppServer(secret) : createFakeClaudeStream(secret);
      const session = 'client' in fake ? await openCodexWorkerSession(fake.client) : openClaudeStreamWorkerSession(fake);
      const sessionEvents: WorkerSessionEvent[] = [];
      const unsubscribe = session.onEvent(event => sessionEvents.push(event));
      let journal = emptyJournal();
      const core = createElsCore({
        load: () => journal,
        save: next => { journal = next; },
        spawn: () => { throw new Error('unexpected PTY spawn'); },
        mailBadges: () => new Map(),
      });
      core.start();
      const store = new WorkerRegistryStore(':memory:');
      const registry = createUnifiedWorkerRegistry({ store });
      const shells = createShellRegistry();
      const shellBridge = createShellWorkerSessionBridge({ shellRegistry: shells, elsCore: core, store, ws: 'sim', cwd: ctx.universeRoot, bindOnRegister: 'explicit' });
      const shell = makeSimShellHandle('shell');
      const shellBinding = shellBridge.registerShell(shell.handle);
      const events: WorkerCompletionEvent[] = [];
      registry.onCompletion(event => events.push(event));
      try {
        const binding = { core, registry, session, owner: 'operator', ws: 'sim', cwd: ctx.universeRoot, title: engine };
        const tab = await openCliWorkerTab(binding);
        if (await openCliWorkerTab(binding) !== tab || store.getWorker(tab.worker.id)?.owner !== binding.owner) {
          throw new Error('CLI hand did not retain its owner and identity on repeated binding');
        }
        const envelope: MessageEnvelope = { id: 'one', from: 'operator', to: tab.pane, kind: 'request', priority: 'normal', body: 'work' };
        if (!(await tab.deliver('send', envelope)).ok) throw new Error('send rejected');
        await until(() => tab.state() === 'needs-approval');
        const approvalBadge = paneBadge(journal, tab.pane);
        if (approvalBadge.label !== '[? needs-approval]' || store.getWorker(tab.worker.id)?.actualState !== 'needs-approval') throw new Error('approval badge mismatch');
        if (!(await tab.deliver('steer', envelope)).ok) throw new Error('steer rejected');
        if (registry.list().filter(row => row.kind === 'cli').length !== 1) throw new Error('cli registry count mismatch');
        await tab.answer(true);
        await until(() => events.length === 1);
        const terminalEvents = sessionEvents.slice(sessionEvents.findIndex(event => event.kind === 'state' && event.state === 'done'));
        if (JSON.stringify(terminalEvents) !== JSON.stringify([{ kind: 'state', state: 'done' }, { kind: 'result', ok: true }])) {
          throw new Error('unexpected events at or after completion');
        }
        shell.done(0, Date.now());
        const approval = [...fake.device.approvals];
        if (approval.length !== 1 || approval[0] !== (engine === 'codex' ? 'accept' : 'allow')) {
          throw new Error('fake device did not receive one approval');
        }
        const tabs = journal.tabs.filter(row => row.focusPaneId === tab.pane || row.label === engine).length;
        const registrations = store.eventsSince(0).filter(event => event.type === 'registered' && event.workerId === tab.worker.id).length;
        if (tabs !== 1 || registrations !== 1 || events[0]?.workerId !== tab.worker.id || events[0].outcome !== 'done') {
          throw new Error('expected one CLI tab, registration and completion');
        }
        const stopFake = engine === 'codex' ? createFakeCodexAppServer(secret) : createFakeClaudeStream(secret);
        const stopSession = 'client' in stopFake ? await openCodexWorkerSession(stopFake.client) : openClaudeStreamWorkerSession(stopFake);
        try {
          const stopBindingOpts = { ...binding, session: stopSession, title: `${engine}-stop` };
          const stopTab = await openCliWorkerTab(stopBindingOpts);
          const repeatedStopTab = await openCliWorkerTab(stopBindingOpts);
          if (repeatedStopTab !== stopTab) throw new Error('CLI stop handle changed on repeated binding');
          const stopShell = makeSimShellHandle('shell-stop');
          const stopBinding = shellBridge.registerShell(stopShell.handle);
          const cliStopped = repeatedStopTab.stop('stop');
          const shellStopped = shellBridge.stopShellWorker(stopShell.handle.id);
          const cli: WorkerTerminalEvidence = {
            doneBadge: paneBadge(journal, tab.pane),
            stopBadge: paneBadge(journal, stopTab.pane),
            stopAccepted: cliStopped,
            doneEvents: terminalEventShapes(store, tab.worker.id, 'done'),
            stopEvents: terminalEventShapes(store, stopTab.worker.id, 'failed'),
          };
          const shellEvidence: WorkerTerminalEvidence = {
            doneBadge: paneBadge(journal, shellBinding.paneId),
            stopBadge: paneBadge(journal, stopBinding.paneId),
            stopAccepted: shellStopped,
            doneEvents: terminalEventShapes(store, shellBinding.workerId, 'done'),
            stopEvents: terminalEventShapes(store, stopBinding.workerId, 'failed'),
          };
          if (!shellStopped || stopShell.handle.status !== 'killed'
            || shellEvidence.doneBadge.state !== 'done' || shellEvidence.stopBadge.state !== 'exited'
            || shellEvidence.doneEvents.length !== 1 || shellEvidence.stopEvents.length !== 1
            || !isDeepStrictEqual(cli, shellEvidence)) throw new Error('CLI and shell terminal behavior differs');

          const evidence: CliWorkerParityEvidence = { engine, tabs, registrations, approval, approvalBadge, cli, shell: shellEvidence };
          const output = JSON.stringify({ events, sessionEvents, rows: registry.list(), journal, evidence });
          const credentialValuePrinted = output.split(secret).length - 1;
          const credentialLine = `credential value printed ${credentialValuePrinted}`;
          if (credentialValuePrinted) throw new Error(credentialLine);
          ctx.recorder.event('cli-worker:result', {
            ...evidence, badge: approvalBadge.label, send: 1, steer: 1, done: 1,
            shellDoneShapeEqual: true, shellStopShapeEqual: true, credentialValuePrinted, credentialLine, terminalEvents,
          });
        } finally { await stopSession.close(); }
      } catch (error) {
        return { ok: false, reason: 'cli worker adapter mismatch', diff: error instanceof Error ? error.message : 'unknown failure' };
      } finally { unsubscribe(); await session.close(); shellBridge.dispose(); shells.dispose(); registry.dispose(); store.close(); }
    }
    return { ok: true };
  },
}];
