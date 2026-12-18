// DESKTOP-PROJECT-CHAT-BIND — /app/chat?project=<id> sends `projectId`; the turn gets that project's passages and the
// conversation is stored with the project. Expectations are literals written from the fixtures below (rule 11).
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaemonSessionHistory } from '../boot/daemon-runtime.js';
import * as coreTurnModule from '../core-turn/run-core-turn.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { handlePromptPost, handlePromptStreamPost } from '../nexus/api/meta-api.js';
import { createSession, loadSession } from '../session/index.js';
import { ProjectStore } from './project-store.js';
import { getProjectKnowledge } from './project-knowledge.js';
import {
  bindSessionProject,
  requestedProjectFromPromptMeta,
  requestedProjectId,
  resolveSessionProjectKnowledge,
} from './session-context.js';

let root: string;
const saved = { session: process.env.ELANOUS_SESSION_ROOT, state: process.env.ELANOUS_STATE_DIR };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'project-chat-bind-'));
  setElanousConfigDir(join(root, 'config'));
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
});
afterEach(() => {
  mock.restore();
  resetElanousConfigDir();
  for (const [key, value] of [['ELANOUS_SESSION_ROOT', saved.session], ['ELANOUS_STATE_DIR', saved.state]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

async function releaseProject(): Promise<string> {
  const folder = join(root, 'desktop');
  mkdirSync(folder, { recursive: true });
  const id = new ProjectStore(join(root, 'config')).create({ name: 'desktop', primaryFolder: folder }).id;
  await getProjectKnowledge().addUpload(id, 'release.md', enc('The codename of the 1204 desktop preview is BLUE-HERON-42.\n'));
  return id;
}

test('a requested project id is kept only when it names an existing project', async () => {
  const id = await releaseProject();
  expect(requestedProjectId(id)).toBe(id);
  expect(requestedProjectId('no-such-project')).toBeUndefined();
  expect(requestedProjectId(42)).toBeUndefined();
  expect(requestedProjectId('  ')).toBeUndefined();
  expect(requestedProjectId(undefined)).toBeUndefined();
  expect(requestedProjectFromPromptMeta({ elanous: { projectId: id } })).toBe(id);
  expect(requestedProjectFromPromptMeta({ elanous: { pwaPersonaId: 'p' } })).toBeUndefined();
  expect(requestedProjectFromPromptMeta(undefined)).toBeUndefined();
});

test('a conversation not yet on disk gets the requested project passages; its own project still wins', async () => {
  const id = await releaseProject();
  const block = resolveSessionProjectKnowledge('desktop-chat-new', 'What is the codename of the 1204 desktop preview?', id)!;
  expect(block).toContain('[1] release.md · line 1');
  expect(block).toContain('BLUE-HERON-42');
  expect(resolveSessionProjectKnowledge('desktop-chat-new', 'What is the codename of the 1204 desktop preview?')).toBeUndefined();

  const otherFolder = join(root, 'other');
  mkdirSync(otherFolder, { recursive: true });
  const other = new ProjectStore(join(root, 'config')).create({ name: 'other', primaryFolder: otherFolder }).id;
  const ownSession = createSession({ projectId: other });
  expect(resolveSessionProjectKnowledge(ownSession.id, 'What is the codename of the 1204 desktop preview?', id)).toBeUndefined();
});

test('binding writes the project once the conversation exists and never re-binds one that has a project', async () => {
  const id = await releaseProject();
  expect(bindSessionProject('not-on-disk-yet', id)).toBe(false);
  const general = createSession();
  expect(bindSessionProject(general.id, id)).toBe(true);
  expect(loadSession(general.id)?.meta.projectId).toBe(id);
  const owned = createSession({ projectId: 'project-a' });
  expect(bindSessionProject(owned.id, id)).toBe(false);
  expect(loadSession(owned.id)?.meta.projectId).toBe('project-a');
});

/** One real prompt handler with the model turn mocked; returns what the model was sent. */
async function promptSeen(route: 'prompt' | 'stream', body: Record<string, unknown>): Promise<string> {
  let seen = '';
  spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async (ctx) => {
    seen = JSON.stringify(ctx.messages);
    return { stopReason: 'end_turn', finalText: 'OK' };
  });
  const opts = { noAuth: true, history: new DaemonSessionHistory(), toolCwd: process.cwd() };
  const init = { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic' }, body: JSON.stringify(body) };
  if (route === 'prompt') {
    expect((await handlePromptPost(new Request('http://test/v1/prompt', init), opts)).status).toBe(200);
  } else {
    const response = await handlePromptStreamPost(new Request('http://test/v1/prompt/stream', init), opts);
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    while (!(await reader.read()).done) { /* drain to the end of the turn */ }
  }
  return seen;
}

for (const route of ['prompt', 'stream'] as const) {
  test(`${route}: project local instruction files reach the model, not other projects`, async () => {
    const id = await releaseProject();
    writeFileSync(join(root, 'desktop', 'AGENTS.local.md'), 'AGENT-LOCAL-ONLY');
    writeFileSync(join(root, 'desktop', 'CLAUDE.local.md'), 'CLAUDE-LOCAL-ONLY');
    const session = createSession();
    const seen = await promptSeen(route, { sessionId: session.id, projectId: id, userText: 'Hello' });
    expect(seen).toContain('AGENT-LOCAL-ONLY');
    expect(seen).toContain('CLAUDE-LOCAL-ONLY');
    mock.restore();
    const unassigned = createSession();
    const other = await promptSeen(route, { sessionId: unassigned.id, userText: 'Hello' });
    expect(other).not.toContain('AGENT-LOCAL-ONLY');
    expect(other).not.toContain('CLAUDE-LOCAL-ONLY');
  });
  test(`${route}: projectId puts the passage in the system prompt and stores the project on the conversation`, async () => {
    const id = await releaseProject();
    const session = createSession();
    const seen = await promptSeen(route, { sessionId: session.id, projectId: id, userText: 'What is the codename of the 1204 desktop preview?' });
    expect(seen).toContain('BLUE-HERON-42');
    expect(loadSession(session.id)?.meta.projectId).toBe(id);
  });

  test(`${route}: an unknown projectId is ignored — no passage, no binding, the turn still runs`, async () => {
    await releaseProject();
    const session = createSession();
    const seen = await promptSeen(route, { sessionId: session.id, projectId: 'no-such-project', userText: 'What is the codename of the 1204 desktop preview?' });
    expect(seen).not.toContain('BLUE-HERON-42');
    expect(seen).toContain('What is the codename of the 1204 desktop preview?');
    expect(loadSession(session.id)?.meta.projectId).toBeUndefined();
  });
}
