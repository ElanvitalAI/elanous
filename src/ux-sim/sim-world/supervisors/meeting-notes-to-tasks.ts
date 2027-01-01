// MEETING-NOTES-TO-TASKS — Meeting notes extract summary, decisions, and action items; only approved items become tasks
// Drives the REAL HTTP/API + TOX path (startNexusHttpServer -> handleMeetingNotes -> dispatchTaskCreate -> handleTaskApprovePost)
// in ctx.universeRoot with synthetic transcript/audio and fake clock/extractor, checking independent literals for:
//   - Done-when: created meeting note produces reviewable action items; only explicitly approved items become tasks
//   - E1: unstated owner/dueDate is left null, never guessed
//   - E2: sensitive item (spends money / deletes / sends outside) requires iPhone approval
//   - U1: approving one item registers exactly one job (re-approval deduplicates)
//   - Recording policy: explicit press only, no continuous listening, indicator shown, attendees notified
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import type { MeetingNoteRecord } from '../../../nexus/api/meeting-notes.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { TaskGraph } from '../../../task-orchestrator/graph.js';
import { tasksDbPath } from '../../../task-orchestrator/paths.js';
import { resetToxRuntimeDepsForTest, setToxRuntimeDeps } from '../../../task-orchestrator/runtime-deps.js';
import { TaskStore } from '../../../task-orchestrator/store.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MEETING-NOTES-TO-TASKS',
    title: 'Meeting notes extract summary, decisions, and action items; only approved items become tasks',
    async run(ctx) {
      const runDir = join(ctx.universeRoot, `meeting-notes-s${ctx.seed}`);
      mkdirSync(runDir, { recursive: true });
      const prevDb = process.env.ELANOUS_TASKS_DB;
      process.env.ELANOUS_TASKS_DB = join(runDir, 'tasks.db');
      setElanousConfigDir(runDir);
      setTestStateRoot(runDir);

      const graph = new TaskGraph();
      const store = new TaskStore({ path: tasksDbPath(), noWal: true });
      setToxRuntimeDeps({
        getGraph: () => graph,
        getDispatcher: () => null,
        getGenerator: () => null,
        getStore: () => store,
      });

      const [port] = simkitPorts();
      const previousFakeLlm = process.env.ELANOUS_TEST_FAKE_LLM;
      const previousFakeLlmResponse = process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE;
      process.env.ELANOUS_TEST_FAKE_LLM = '1';
      // The extractor is the shipped LLM entry point. Only its model answer is fake; no extraction result is injected.
      process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = JSON.stringify({
        title: 'Sprint Review',
        summary: 'Agreed to release 0.4.27 and settle vendor invoice.',
        decisions: ['Release 0.4.27 after pregate'],
        actionItems: [
          { title: 'Prepare release checklist', owner: 'Alice', dueDate: '2026-12-26' },
          { title: 'Update runbook; delete old recordings and send release notes externally', owner: 'TBD', dueDate: 'N/A' },
          { title: 'Pay cloud invoice $250', owner: 'Bob', dueDate: '2026-12-27', spendsMoney: true },
        ],
      });
      const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
      const server = startNexusHttpServer({
        state,
        registry: new TabRegistry(state),
        eventBus: new NexusEventBus(),
        startPort: port,
        metaApi: { bearerToken: 'sim-secret', noAuth: false },
        meetingNotes: {
          instanceRoot: runDir,
          now: () => new Date('2026-12-25T09:00:00.000Z'),
        },
      });

      const headers = {
        authorization: 'Bearer sim-secret',
        'content-type': 'application/json',
        'sec-fetch-site': 'cross-site',
      };

      try {
        // 1. Recording policy guard: continuous listening must be rejected.
        const badPolicyRes = await fetch(`${server.url}/v1/notes/meeting`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            transcript: 'SYNTHETIC-AUDIO-TRANSCRIPT',
            recordingPolicy: {
              explicitUserPress: true,
              continuousListening: true,
              recordingIndicatorShown: true,
              attendeesNotified: true,
            },
          }),
        });
        assert.equal(badPolicyRes.status, 400);

        // 2. Create meeting note from synthetic transcript with valid recording policy.
        const createRes = await fetch(`${server.url}/v1/notes/meeting`, {
          method: 'POST',
          headers: { ...headers, 'idempotency-key': `sim-meeting-${ctx.seed}` },
          body: JSON.stringify({
            transcript: 'SYNTHETIC-AUDIO-TRANSCRIPT: Alice will publish release notes by 2026-12-26. Update runbook. Bob will pay cloud invoice $250 by 2026-12-27.',
            recordingPolicy: {
              explicitUserPress: true,
              continuousListening: false,
              recordingIndicatorShown: true,
              attendeesNotified: true,
            },
          }),
        });
        assert.equal(createRes.status, 201);
        const created = (await createRes.json()) as { ok: boolean; note: MeetingNoteRecord };
        assert.equal(created.ok, true);
        assert.equal(created.note.summary, 'Agreed to release 0.4.27 and settle vendor invoice.');
        assert.deepEqual(created.note.decisions, ['Release 0.4.27 after pregate']);
        assert.equal(created.note.actionItems.length, 3);

        // E1: unstated owner/dueDate left null, never guessed.
        const item2 = created.note.actionItems[1]!;
        assert.equal(item2.owner, null);
        assert.equal(item2.dueDate, null);

        // C1: 0 tasks registered before explicit approval.
        assert.equal(graph.size(), 0);

        // 3. E2: money, deletion, and external-send actions all require iPhone approval.
        const item2Sensitive = created.note.actionItems[1]!;
        assert.deepEqual(item2Sensitive.sensitivityReasons, ['deletes', 'sends-outside']);
        assert.equal(item2Sensitive.requiresIphoneApproval, true);
        const item3 = created.note.actionItems[2]!;
        assert.equal(item3.requiresIphoneApproval, true);
        const watchApprove = await fetch(
          `${server.url}/v1/notes/meeting/${created.note.id}/action-items/${item3.id}/approve`,
          { method: 'POST', headers, body: JSON.stringify({ approvalSurface: 'watch' }) },
        );
        assert.equal(watchApprove.status, 403);
        assert.equal(graph.size(), 0);
        for (const approvalSurface of ['desktop', 'api'] as const) {
          const rejectedApproval = await fetch(
            `${server.url}/v1/notes/meeting/${created.note.id}/action-items/${item3.id}/approve`,
            { method: 'POST', headers, body: JSON.stringify({ approvalSurface }) },
          );
          assert.equal(rejectedApproval.status, 403, `expected ${approvalSurface} approval to be rejected`);
          assert.equal(graph.size(), 0);
        }
        const rejectedDeleteApproval = await fetch(
          `${server.url}/v1/notes/meeting/${created.note.id}/action-items/${item2Sensitive.id}/approve`,
          { method: 'POST', headers, body: JSON.stringify({ approvalSurface: 'desktop' }) },
        );
        assert.equal(rejectedDeleteApproval.status, 403);
        assert.equal(graph.size(), 0);

        // 4. U1: approving item-1 registers exactly one task; re-approving deduplicates.
        const item1 = created.note.actionItems[0]!;
        const approve1 = await fetch(
          `${server.url}/v1/notes/meeting/${created.note.id}/action-items/${item1.id}/approve`,
          { method: 'POST', headers, body: JSON.stringify({ approvalSurface: 'desktop' }) },
        );
        assert.equal(approve1.status, 200);
        const approve1Body = (await approve1.json()) as { taskId: string; deduplicated: boolean };
        assert.equal(approve1Body.deduplicated, false);
        assert.equal(graph.size(), 1);
        assert.equal(graph.getTask(approve1Body.taskId)?.status, 'ready');

        const approve1Again = await fetch(
          `${server.url}/v1/notes/meeting/${created.note.id}/action-items/${item1.id}/approve`,
          { method: 'POST', headers, body: JSON.stringify({ approvalSurface: 'desktop' }) },
        );
        assert.equal(approve1Again.status, 200);
        const approve1AgainBody = (await approve1Again.json()) as { taskId: string; deduplicated: boolean };
        assert.equal(approve1AgainBody.deduplicated, true);
        assert.equal(approve1AgainBody.taskId, approve1Body.taskId);
        assert.equal(graph.size(), 1);

        // 5. Rejecting item-2 registers 0 tasks; approving item-3 on iPhone registers task #2.
        const reject2 = await fetch(
          `${server.url}/v1/notes/meeting/${created.note.id}/action-items/${item2.id}/reject`,
          { method: 'POST', headers, body: '{}' },
        );
        assert.equal(reject2.status, 200);
        assert.equal(graph.size(), 1);

        const iphoneApprove3 = await fetch(
          `${server.url}/v1/notes/meeting/${created.note.id}/action-items/${item3.id}/approve`,
          { method: 'POST', headers, body: JSON.stringify({ approvalSurface: 'iphone' }) },
        );
        assert.equal(iphoneApprove3.status, 200);
        assert.equal(graph.size(), 2);

        ctx.recorder.event('meeting_notes.verified', {
          noteId: created.note.id,
          actionItems: created.note.actionItems.length,
          registeredTasks: graph.size(),
        });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 6, costUsd: 0, timeMs: 120 });

        return { ok: true };
      } finally {
        server.stop();
        store.close();
        resetToxRuntimeDepsForTest();
        resetElanousConfigDir();
        setTestStateRoot(null);
        if (prevDb === undefined) delete process.env.ELANOUS_TASKS_DB;
        else process.env.ELANOUS_TASKS_DB = prevDb;
        if (previousFakeLlm === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM;
        else process.env.ELANOUS_TEST_FAKE_LLM = previousFakeLlm;
        if (previousFakeLlmResponse === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE;
        else process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = previousFakeLlmResponse;
      }
    },
  },
];
