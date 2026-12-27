import { afterAll, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { TaskGraph } from '../../task-orchestrator/graph.js';
import { tasksDbPath } from '../../task-orchestrator/paths.js';
import { resetToxRuntimeDepsForTest, setToxRuntimeDeps } from '../../task-orchestrator/runtime-deps.js';
import { TaskStore } from '../../task-orchestrator/store.js';
import { setUserConfigOverlay } from '../../user-config.js';
import { setTestStateRoot } from '../paths.js';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { NexusEventBus } from './event-bus.js';
import { startNexusHttpServer } from './http-server.js';
import type { ExtractedMeetingNote, MeetingNoteRecord } from './meeting-notes.js';

const dir = mkdtempSync(join(tmpdir(), 'nexus-meeting-notes-'));
const previousTasksDb = process.env.ELANOUS_TASKS_DB;
process.env.ELANOUS_TASKS_DB = join(dir, 'tasks.db');
setElanousConfigDir(dir);
setTestStateRoot(dir);
const graph = new TaskGraph();
const store = new TaskStore({ path: tasksDbPath(), noWal: true });
setToxRuntimeDeps({ getGraph: () => graph, getDispatcher: () => null, getGenerator: () => null, getStore: () => store });
const state = createNexusState({ nexusVersion: 'test', phase: 'test' });

let extractorMode: 'normal' | 'fail' | 'malformed' = 'normal';
const server = startNexusHttpServer({
  state,
  registry: new TabRegistry(state),
  eventBus: new NexusEventBus(),
  startPort: 49000 + Math.floor(Math.random() * 1000),
  metaApi: { bearerToken: 'secret', noAuth: false },
  meetingNotes: {
    instanceRoot: dir,
    now: () => new Date('2026-12-25T01:00:00.000Z'),
    extract: async ({ transcript }) => {
      if (extractorMode === 'fail') throw new Error('upstream extractor timeout');
      if (extractorMode === 'malformed') return { summary: '', decisions: [], actionItems: [] } as unknown as ExtractedMeetingNote;
      if (transcript.includes('info-only')) {
        return { title: 'Info Sync', summary: 'Shared status updates.', decisions: ['Keep current schedule'], actionItems: [] };
      }
      return {
        title: 'Weekly Ops Sync',
        summary: 'Reviewed release readiness and vendor invoice.',
        decisions: ['Ship 0.4.27 after pregate passes'],
        actionItems: [
          { title: 'Prepare release checklist', owner: 'Alice', dueDate: '2026-12-26' },
          { title: 'Review architecture doc', owner: 'unknown', dueDate: null },
          { title: 'Pay vendor invoice $400', owner: 'Bob', dueDate: '2026-12-27', spendsMoney: true },
        ],
      };
    },
  },
});

afterAll(() => {
  server.stop();
  store.close();
  resetToxRuntimeDepsForTest();
  setUserConfigOverlay(null);
  resetElanousConfigDir();
  setTestStateRoot(null);
  if (previousTasksDb === undefined) delete process.env.ELANOUS_TASKS_DB;
  else process.env.ELANOUS_TASKS_DB = previousTasksDb;
  rmSync(dir, { recursive: true, force: true });
});

const authHeaders = {
  authorization: 'Bearer secret',
  'content-type': 'application/json',
  'sec-fetch-site': 'cross-site',
};

const VALID_POLICY = {
  explicitUserPress: true,
  continuousListening: false,
  recordingIndicatorShown: true,
  attendeesNotified: true,
};

test('C1/E1/E2/U1: extracts summary, decisions, and action items; leaves unstated owner/dueDate empty; requires iPhone for sensitive tasks; registers exactly one job per approved item', async () => {
  const logSpy = spyOn(debug, 'log');
  const syntheticTranscript = 'SYNTHETIC-MEETING-TRANSCRIPT: Alice will prepare release checklist by 2026-12-26. Someone should review architecture doc. Bob will pay vendor invoice $400 by 2026-12-27.';

  const createRes = await fetch(`${server.url}/v1/notes/meeting`, {
    method: 'POST',
    headers: { ...authHeaders, 'idempotency-key': 'meeting-idem-0001' },
    body: JSON.stringify({ transcript: syntheticTranscript, recordingPolicy: VALID_POLICY }),
  });
  expect(createRes.status).toBe(201);
  const created = await createRes.json() as { ok: boolean; note: MeetingNoteRecord; deduplicated: boolean };
  expect(created.ok).toBe(true);
  expect(created.deduplicated).toBe(false);
  expect(created.note.decisions).toEqual(['Ship 0.4.27 after pregate passes']);
  expect(created.note.actionItems).toHaveLength(3);

  // E1: unstated owner/dueDate left null, never guessed.
  const unstated = created.note.actionItems[1]!;
  expect(unstated.owner).toBeNull();
  expect(unstated.dueDate).toBeNull();

  // No tasks registered in TOX before explicit approval.
  expect(graph.size()).toBe(0);

  // Repeated idempotency key returns same note without duplicating.
  const dupRes = await fetch(`${server.url}/v1/notes/meeting`, {
    method: 'POST',
    headers: { ...authHeaders, 'idempotency-key': 'meeting-idem-0001' },
    body: JSON.stringify({ transcript: syntheticTranscript, recordingPolicy: VALID_POLICY }),
  });
  expect(dupRes.status).toBe(200);
  const dup = await dupRes.json() as { note: MeetingNoteRecord; deduplicated: boolean };
  expect(dup.deduplicated).toBe(true);
  expect(dup.note.id).toBe(created.note.id);

  // E2: sensitive item (spendsMoney) refused on non-iPhone surface.
  const sensitiveItem = created.note.actionItems[2]!;
  expect(sensitiveItem.requiresIphoneApproval).toBe(true);
  const watchApprove = await fetch(`${server.url}/v1/notes/meeting/${created.note.id}/action-items/${sensitiveItem.id}/approve`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ approvalSurface: 'watch' }),
  });
  expect(watchApprove.status).toBe(403);
  expect(graph.size()).toBe(0);

  // U1: approving item-1 registers exactly one task; concurrent/repeated approval still registers 1.
  const normalItem = created.note.actionItems[0]!;
  const [approve1, approve2] = await Promise.all([
    fetch(`${server.url}/v1/notes/meeting/${created.note.id}/action-items/${normalItem.id}/approve`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ approvalSurface: 'desktop' }),
    }),
    fetch(`${server.url}/v1/notes/meeting/${created.note.id}/action-items/${normalItem.id}/approve`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ approvalSurface: 'desktop' }),
    }),
  ]);
  expect(approve1.status).toBe(200);
  expect(approve2.status).toBe(200);
  const body1 = await approve1.json() as { taskId: string; deduplicated: boolean };
  const body2 = await approve2.json() as { taskId: string; deduplicated: boolean };
  expect(body1.taskId).toBe(body2.taskId);
  expect(body1.deduplicated !== body2.deduplicated).toBe(true);
  expect(graph.size()).toBe(1);
  expect(graph.getTask(body1.taskId)?.status).toBe('ready');

  // Approving sensitive item on iPhone succeeds and registers task #2.
  const iphoneApprove = await fetch(`${server.url}/v1/notes/meeting/${created.note.id}/action-items/${sensitiveItem.id}/approve`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ approvalSurface: 'iphone' }),
  });
  expect(iphoneApprove.status).toBe(200);
  expect(graph.size()).toBe(2);

  // Rejecting item-2 leaves it rejected and never creates a task.
  const rejectRes = await fetch(`${server.url}/v1/notes/meeting/${created.note.id}/action-items/${unstated.id}/reject`, {
    method: 'POST',
    headers: authHeaders,
    body: '{}',
  });
  expect(rejectRes.status).toBe(200);
  expect(graph.size()).toBe(2);

  // Privacy: transcript text never logged.
  const logged = logSpy.mock.calls.map(c => JSON.stringify(c)).join('\n');
  expect(logged).not.toContain('SYNTHETIC-MEETING-TRANSCRIPT');
  logSpy.mockRestore();
});

test('recording policy, raw audio rejection, and failure-is-not-success edges', async () => {
  // Unauthenticated request rejected.
  const unauth = await fetch(`${server.url}/v1/notes/meeting`, { method: 'GET' });
  expect(unauth.status).toBe(401);

  // Continuous listening rejected.
  const contRes = await fetch(`${server.url}/v1/notes/meeting`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      transcript: 'Hello',
      recordingPolicy: { ...VALID_POLICY, continuousListening: true },
    }),
  });
  expect(contRes.status).toBe(400);

  // Missing explicit user press rejected.
  const noPress = await fetch(`${server.url}/v1/notes/meeting`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      transcript: 'Hello',
      recordingPolicy: { ...VALID_POLICY, explicitUserPress: false },
    }),
  });
  expect(noPress.status).toBe(400);

  // Raw audio bytes rejected.
  const rawAudio = await fetch(`${server.url}/v1/notes/meeting`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      transcript: 'Hello',
      audioBase64: 'UklGRg==',
      recordingPolicy: VALID_POLICY,
    }),
  });
  expect(rawAudio.status).toBe(400);

  // Empty transcript rejected.
  const emptyRes = await fetch(`${server.url}/v1/notes/meeting`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ transcript: '   ', recordingPolicy: VALID_POLICY }),
  });
  expect(emptyRes.status).toBe(400);

  // Extractor failure returns 502 (never 200/empty).
  extractorMode = 'fail';
  const failRes = await fetch(`${server.url}/v1/notes/meeting`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ transcript: 'Some transcript', recordingPolicy: VALID_POLICY }),
  });
  expect(failRes.status).toBe(502);

  // Malformed extractor output returns 502.
  extractorMode = 'malformed';
  const badRes = await fetch(`${server.url}/v1/notes/meeting`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ transcript: 'Some transcript', recordingPolicy: VALID_POLICY }),
  });
  expect(badRes.status).toBe(502);

  // 0 action items is valid and creates 0 tasks.
  extractorMode = 'normal';
  const beforeSize = graph.size();
  const infoRes = await fetch(`${server.url}/v1/notes/meeting`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ transcript: 'info-only status meeting', recordingPolicy: VALID_POLICY }),
  });
  expect(infoRes.status).toBe(201);
  const infoBody = await infoRes.json() as { note: MeetingNoteRecord };
  expect(infoBody.note.actionItems).toEqual([]);
  expect(graph.size()).toBe(beforeSize);
});
