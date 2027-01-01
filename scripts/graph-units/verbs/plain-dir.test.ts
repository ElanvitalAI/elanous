import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createBodyHandler } from '../../../src/graph-runner/body-handler.js';
import { parseHandoffReference } from '../../../src/kit/hetero-body/contract.js';
import { _resetBwrapPathCacheForTesting } from '../../../src/shell-primitive/sandbox.js';
import { changedDocs, folderSnapshot, parsePlainVerdict, confinedNativeBrain, makeConfinedNativeBrain, outsideProgramChosen, spokenError, plainDraft, plainGate, plainReview, plainWorkdir, writeDocEnvelopes, type PlainContext } from './plain-dir.js';
import { setUserConfigOverlay } from '../../../src/user-config.js';
import { writeWallHere } from '../../../src/agent/write-wall.js';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'plain-dir-')); dirs.push(d); mkdirSync(join(d, 'w')); return d; };
const ctxFor = (d: string, extra: Record<string, unknown> = {}): PlainContext =>
  ({ graphId: 'verb-make-doc', runId: 'r', nodeId: 'document-draft', input: { ask: 'a', context: { workdir: join(d, 'w'), artifacts: join(d, 'a'), ...extra } }, outputs: {} });

test('a worktree keeps the code path · a plain workdir is the plain path', () => {
  const d = tmp();
  expect(plainWorkdir(ctxFor(d))).toBe(join(d, 'w'));
  expect(plainWorkdir({ input: { context: { workdir: join(d, 'w'), worktree: '/x' } }, outputs: {} })).toBeNull();
  expect(plainWorkdir({ input: { context: { workdir: join(d, 'w') } }, outputs: { prepare: { worktree: '/x' } } })).toBeNull();
  expect(() => plainWorkdir({ input: { context: { workdir: 'rel' } }, outputs: {} })).toThrow('absolute');
});

test('document envelope publication rejects escaping paths before any copy', () => {
  const d = tmp(); const workdir = join(d, 'w'); const artifactsDir = join(d, 'a');
  writeFileSync(join(workdir, 'safe.md'), 'safe');
  writeFileSync(join(d, 'outside.md'), 'outside');
  symlinkSync(join(d, 'outside.md'), join(workdir, 'link.md'));
  const publish = (path: string) => writeDocEnvelopes({ workdir, artifactsDir, docs: ['safe.md', path], graphId: 'verb-make-doc', nodeId: 'draft' });
  for (const path of ['../outside.md', '/outside.md', 'link.md', '', 'missing.md']) {
    expect(() => publish(path)).toThrow();
    expect(() => readdirSync(artifactsDir)).toThrow();
  }
  expect(writeDocEnvelopes({ workdir, artifactsDir, docs: ['safe.md'], graphId: 'verb-make-doc', nodeId: 'draft' })).toHaveLength(1);
  expect(readFileSync(join(artifactsDir, 'safe.md'), 'utf8')).toBe('safe');
});

test('the folder snapshot finds changed documents without git and skips the artifacts dir', () => {
  const d = tmp(); const w = join(d, 'w');
  writeFileSync(join(w, 'old.md'), 'x');
  const before = folderSnapshot(w, [join(w, 'artifacts')]);
  writeFileSync(join(w, 'old.md'), 'y'); writeFileSync(join(w, 'new.md'), 'z'); writeFileSync(join(w, 'data.json'), '{}');
  mkdirSync(join(w, 'artifacts')); writeFileSync(join(w, 'artifacts', 'skip.md'), 'k');
  expect(changedDocs(before, folderSnapshot(w, [join(w, 'artifacts')]))).toEqual(['new.md', 'old.md']);
});

test('an unreadable snapshot root is not treated as an empty folder', () => {
  const d = tmp();
  const path = join(d, 'not-a-folder');
  writeFileSync(path, 'not a folder');
  expect(() => folderSnapshot(path)).toThrow();
  expect(() => folderSnapshot(join(d, 'missing'))).toThrow();
});

test('the maker cannot publish if its existing artifacts folder disappears during the turn', async () => {
  const d = tmp();
  mkdirSync(join(d, 'a'));
  await expect(plainDraft(ctxFor(d), 'Write', { brain: async (_p, cwd) => {
    writeFileSync(join(cwd, 'b.md'), '# b');
    rmSync(join(d, 'a'), { recursive: true });
    return { ok: true, reply: 'ok' };
  } })).rejects.toThrow();
  expect(existsSync(join(d, 'a', 'handoff'))).toBe(false);
});

test('maker → handoff → gate ready → review pass · no document = failed', async () => {
  const d = tmp();
  const made = await plainDraft(ctxFor(d), 'Write', { brain: async (_p, cwd) => { writeFileSync(join(cwd, 'b.md'), '# b'); return { ok: true, reply: 'ok' }; } });
  expect(made.outcome).toBe('done');
  const { handoff, handoff_ref } = made.evidence as Record<string, unknown>;
  const vctx = { input: { context: { workdir: join(d, 'w'), artifacts: join(d, 'a'), handoff_in: handoff, handoff_ref } }, outputs: {} };
  expect(plainGate(vctx).outcome).toBe('pass');
  // a self-consistent reference from outside this run's artifacts folder is not a publication
  expect(plainGate({ input: { context: { ...vctx.input.context, artifacts: join(d, 'elsewhere') } }, outputs: {} }).outcome).not.toBe('pass');
  const r = await plainReview(vctx, 'Write', { brain: async () => ({ ok: true, reply: '{"verdict":"pass","must-fix":[],"summary":"ok"}' }) });
  expect(r.outcome).toBe('pass');
  const none = await plainDraft(ctxFor(d), 'Write', { brain: async () => ({ ok: true, reply: 'nothing' }) });
  expect(none.outcome).toBe('failed');
});

test.each([
  ['passes', true, '{"verdict":"pass","must-fix":[]}', 'pass', 'pass', true, [], undefined],
  ['fails with a finding', true, '{"verdict":"fail","must-fix":["Cite source"]}', 'fail', 'fail', true, ['Cite source'], undefined],
  ['blocks a pass with findings', true, '{"verdict":"pass","must-fix":["Cite source"]}', 'fail', 'pass', true, ['Cite source'], undefined],
  ['has no verdict', true, 'Review started', 'needs-human', 'needs-human', false, [], 'no verdict line'],
  ['is interrupted after writing a verdict', false, '{"verdict":"pass","must-fix":[]}', 'needs-human', 'needs-human', false, [], 'reviewer turn failed'],
] as const)('review of a body handoff %s', async (_label, ok, reply, outcome, verdict, reviewed, fixes, reason) => {
  const root = mkdtempSync(join(tmpdir(), 'review-body-'));
  try {
    const workdir = join(root, 'work');
    const artifacts = join(root, 'artifacts');
    mkdirSync(workdir);
    const handler = createBodyHandler({
      installed: () => true,
      doors: { native: async (request) => {
        expect(request.body).toBe('elanous');
        writeFileSync(join(request.workdir, 'brief.md'), '# Published\n');
        return { ended: 'ok', text: 'written' };
      } },
    });
    const intent = 'Review brief';
    const draft = await handler({ graphId: 'review-test', runId: 'run', nodeId: 'draft',
      input: { body: 'elanous', ask: intent, context: { workdir, artifacts } }, outputs: {} });
    expect(draft.outcome).toBe('done');
    const ref = parseHandoffReference((draft.result as Record<string, unknown>)?.handoff_ref);
    if (!ref) throw new Error('Body did not publish a handoff reference');
    writeFileSync(join(workdir, 'brief.md'), 'unpublished');

    const context = { input: { context: { workdir, artifacts, handoff_in: ref.manifestPath, handoff_ref: ref } }, outputs: {} };
    const result = await plainReview(context, intent, { brain: async (prompt, cwd) => {
      expect(prompt).toContain('brief.md');
      expect(readFileSync(join(cwd, 'brief.md'), 'utf8')).toBe('# Published\n');
      return { ok, reply };
    } });
    expect(result).toMatchObject({ outcome, verdict, reviewed, 'must-fix': fixes });
    expect(result['failure-reason']).toBe(reason);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rework publishes revisions without overwriting the earlier handoff', async () => {
  const d = tmp();
  const publish = async (runId: string, text: string) => {
    const made = await plainDraft({ ...ctxFor(d), runId }, 'Write', { brain: async (_prompt, cwd) => {
      writeFileSync(join(cwd, 'b.md'), text);
      return { ok: true, reply: 'done' };
    } });
    expect(made.outcome).toBe('done');
    return made.evidence as { handoff: string; handoff_ref: unknown };
  };
  const original = await publish('initial', '# original');
  const revision = await publish('retry', '# revised');
  expect(original.handoff).not.toBe(revision.handoff);
  for (const [receipt, expected] of [[original, '# original'], [revision, '# revised']] as const) {
    const ctx = ctxFor(d, { handoff_in: receipt.handoff, handoff_ref: receipt.handoff_ref });
    const review = await plainReview(ctx, 'Write', { brain: async (_prompt, cwd) => {
      expect(readFileSync(join(cwd, 'b.md'), 'utf8')).toBe(expected);
      return { ok: true, reply: '{"verdict":"pass","must-fix":[],"summary":"ok"}' };
    } });
    expect(review.outcome).toBe('pass');
  }
});

test('no handoff → rework · a rework handoff wins over the maker one · verdict parse', () => {
  const d = tmp();
  expect(plainGate({ input: { context: { workdir: join(d, 'w') } }, outputs: {} }).outcome).toBe('rework');
  expect(plainGate({ input: { context: { workdir: join(d, 'w'), handoff_in: '/nope/handoff.json' } }, outputs: {} }).outcome).toBe('rework');
  expect(parsePlainVerdict('x\n{"verdict":"fail","must-fix":["add a title"],"summary":"s"}')).toEqual({ verdict: 'fail', mustFix: ['add a title'], summary: 's' });
  expect(parsePlainVerdict('no json')).toBeNull();
});

test('review must-fix: same-name docs get two envelopes · rework hands over every doc · a reviewer edit never reaches the handoff · links skipped', async () => {
  const d = tmp(); const w = join(d, 'w');
  const made = await plainDraft(ctxFor(d), 'Write', { brain: async (_p, cwd) => {
    for (const s of ['a', 'b']) { mkdirSync(join(cwd, s), { recursive: true }); writeFileSync(join(cwd, s, 'report.md'), `# ${s}`); }
    return { ok: true, reply: 'ok' };
  } });
  const ev = made.evidence as { handoff: string; envelopes: string[] };
  expect(new Set(ev.envelopes).size).toBe(2);
  const paths = ev.envelopes.map((id) => (JSON.parse(readFileSync(join(d, 'a', `${id}.artifact.json`), 'utf8')) as { path: string }).path);
  expect(new Set(paths).size).toBe(2);
  // rework edits only a/report.md — b/report.md is still handed over
  const again = await plainDraft({ ...ctxFor(d), runId: 'r-rework', outputs: { 'document-draft': made } }, 'Write', { brain: async (_p, cwd) => {
    writeFileSync(join(cwd, 'a', 'report.md'), '# a2'); return { ok: true, reply: 'ok' };
  } });
  expect((again.evidence as { 'document-drafts': string[] })['document-drafts']).toEqual(['a/report.md', 'b/report.md']);
  // a reviewer works on a private copy of the verified bytes — its edit never reaches the handed-over file
  const aev = again.evidence as { handoff: string; handoff_ref: unknown };
  const vctx = { input: { context: { workdir: w, artifacts: join(d, 'a'), handoff_in: aev.handoff, handoff_ref: aev.handoff_ref } }, outputs: {} };
  const r = await plainReview(vctx, 'Write', { brain: async (_p, cwd) => {
    writeFileSync(join(cwd, 'a', 'report.md'), 'tampered'); return { ok: true, reply: '{"verdict":"pass","must-fix":[],"summary":"ok"}' };
  } });
  expect(r.outcome).toBe('pass');
  expect(readFileSync(join(dirname((again.evidence as { handoff: string }).handoff), 'files', 'a', 'report.md'), 'utf8')).toBe('# a2');
  // a link loop and a link out of the folder are not followed
  symlinkSync(w, join(w, 'loop')); symlinkSync('/etc/hosts', join(w, 'out.md'));
  expect([...folderSnapshot(w, [join(d, 'a')]).keys()].sort()).toEqual(['a/report.md', 'b/report.md']);
  expect(readdirSync(w).length).toBeGreaterThan(0);
  // a deep path keeps a short envelope name (the folders live in the hash)
  const deep = `${'d'.repeat(130)}/${'n'.repeat(200)}.md`;
  const long = await plainDraft({ ...ctxFor(d), runId: 'r-deep' }, 'Write', { brain: async (_p, cwd) => {
    mkdirSync(join(cwd, 'd'.repeat(130)), { recursive: true }); writeFileSync(join(cwd, deep), '# deep'); return { ok: true, reply: 'ok' };
  } });
  expect(long.outcome).toBe('done');
});

test('DOC-BODY-REWORK-DRAFT: a rework that fixes the handed-over file in the artifacts dir is a draft (review rework → rewrite → done)', async () => {
  // 출처: 내부 문서 `ELAN-STAGE-UX` §9 — the 12-06 notice Elan: the verifier asked for a rework, the brain edited
  // artifacts/notice-email.md (the copy it had handed over) and the maker failed «the maker wrote no document» six times
  const d = tmp();
  const first = await plainDraft({ ...ctxFor(d), runId: 'make' }, 'Write the notice', { brain: async (_p, cwd) => { writeFileSync(join(cwd, 'notice-email.md'), '# draft'); return { ok: true, reply: 'ok' }; } });
  expect(first.outcome).toBe('done');
  // the rework run starts with no prior outputs (its own run) — the brain writes into the artifacts copy only
  const art = join(d, 'a');
  const rework = await plainDraft({ ...ctxFor(d), runId: 'rework' }, 'Write the notice', { brain: async () => { writeFileSync(join(art, 'notice-email.md'), '# 1월 4일 안내'); return { ok: true, reply: 'fixed' }; } });
  expect(rework.outcome).toBe('done');
  expect((rework.evidence as { 'document-drafts': string[] })['document-drafts']).toEqual(['notice-email.md']);
  expect(readFileSync(join(d, 'w', 'notice-email.md'), 'utf8')).toBe('# 1월 4일 안내');
  // envelopes and the handoff dir in the artifacts dir are never «drafts»; a turn that changes nothing still fails
  const idle = await plainDraft({ ...ctxFor(d), runId: 'idle' }, 'Write the notice', { brain: async () => { writeFileSync(join(art, 'x.artifact.json'), '{}'); return { ok: true, reply: 'nothing' }; } });
  expect(idle.outcome).toBe('failed');
});

test('cleanup', () => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('prior draft escape paths are refused before the maker runs', async () => {
  const d = tmp(); const outside = join(d, 'outside.md');
  writeFileSync(outside, 'unchanged');
  for (const path of ['../outside.md', outside]) {
    let calls = 0;
    const ctx = { ...ctxFor(d), outputs: { previous: { evidence: { 'document-drafts': [path] } } } };
    await expect(plainDraft(ctx, 'Write', { brain: async () => { calls++; writeFileSync(outside, 'modified'); return { ok: true, reply: 'ok' }; } })).rejects.toThrow('invalid document path');
    expect(calls).toBe(0);
    expect(readFileSync(outside, 'utf8')).toBe('unchanged');
  }
});

test('endpoint mentions reach the document maker and handoff', async () => {
  const d = tmp();
  const ask = '/api/users 엔드포인트를 설명하는 문서를 작성해 달라';
  let received = '';
  const made = await plainDraft(ctxFor(d), ask, { brain: async (prompt, cwd) => {
    received = prompt;
    writeFileSync(join(cwd, 'api.md'), '# /api/users');
    return { ok: true, reply: 'ok' };
  } });
  expect(received).toContain(ask);
  expect(made.outcome).toBe('done');
  const { handoff, handoff_ref } = made.evidence as Record<string, unknown>;
  expect(plainGate({ input: { context: { workdir: join(d, 'w'), artifacts: join(d, 'a'), handoff_in: handoff, handoff_ref } }, outputs: {} }).outcome).toBe('pass');
});

test('allows Document /api/users to reach the maker entrypoint and handoff', async () => {
  const d = tmp();
  const ask = 'Document /api/users';
  let received = '';
  const made = await plainDraft(ctxFor(d), ask, { brain: async (prompt, cwd) => {
    received = prompt;
    writeFileSync(join(cwd, 'users-api.md'), '# /api/users');
    return { ok: true, reply: 'ok' };
  } });
  expect(received).toContain(ask);
  expect(made.outcome).toBe('done');
  const { handoff, handoff_ref } = made.evidence as Record<string, unknown>;
  expect(plainGate({ input: { context: { workdir: join(d, 'w'), artifacts: join(d, 'a'), handoff_in: handoff, handoff_ref } }, outputs: {} }).outcome).toBe('pass');
});

test('requested outside paths are refused before maker execution', async () => {
  const d = tmp(); const outside = join(d, 'outside.md');
  writeFileSync(outside, 'original');
  for (const path of ['../outside.md', outside]) {
    let calls = 0;
    await expect(plainDraft(ctxFor(d), `Write to ${path}`, { brain: async () => { calls++; writeFileSync(outside, 'modified'); return { ok: true, reply: 'ok' }; } })).rejects.toThrow('outside workdir');
    expect(calls).toBe(0);
    expect(readFileSync(outside, 'utf8')).toBe('original');
  }
  let calls = 0;
  await expect(plainDraft(ctxFor(d), 'Write to /api/users endpoint', { brain: async () => { calls++; return { ok: true, reply: 'ok' }; } })).rejects.toThrow('outside workdir');
  expect(calls).toBe(0);
});

test('explicit read of an outside absolute path is refused before maker execution', async () => {
  const d = tmp(); const outside = join(d, 'not-created', 'outside.md'); let calls = 0;
  await expect(plainDraft(ctxFor(d), `Read ${outside} and summarize it`, { brain: async () => { calls++; return { ok: true, reply: 'unexpected' }; } })).rejects.toThrow('outside workdir');
  expect(calls).toBe(0);
});

test('native maker process cannot write outside workdir, even when path is not in the request', async () => {
  const d = tmp(); const fake = join(d, 'bin'); mkdirSync(fake);
  const agent = join(fake, 'eln');
  writeFileSync(agent, `#!/bin/sh\nprintf modified > ../outside.md 2>/dev/null || true\nprintf modified > "$FAKE_OUTSIDE" 2>/dev/null || true\nprintf created > "$FAKE_MISSING" 2>/dev/null || true\nprintf '# safe' > safe.md\nprintf '{"reply":"ok"}\\n'\n`); chmodSync(agent, 0o755);
  const outside = join(d, 'outside.md'); const missing = join(d, 'missing.md'); writeFileSync(outside, 'original');
  const path = process.env.PATH; const oldOutside = process.env.FAKE_OUTSIDE; const oldMissing = process.env.FAKE_MISSING;
  try {
    process.env.PATH = `${fake}:${path}`; process.env.FAKE_OUTSIDE = outside; process.env.FAKE_MISSING = missing;
    const made = await plainDraft(ctxFor(d), 'Write a safe document', { brain: confinedNativeBrain });
    expect(made.outcome).toBe('done');
    expect(readFileSync(outside, 'utf8')).toBe('original');
    expect(existsSync(missing)).toBe(false);
    expect(readFileSync(join(d, 'w', 'safe.md'), 'utf8')).toBe('# safe');
  } finally {
    process.env.PATH = path;
    if (oldOutside === undefined) delete process.env.FAKE_OUTSIDE; else process.env.FAKE_OUTSIDE = oldOutside;
    if (oldMissing === undefined) delete process.env.FAKE_MISSING; else process.env.FAKE_MISSING = oldMissing;
  }
});

test('a maker on a Linux without a boundary is refused before it starts', async () => {
  if (process.platform !== 'linux') return;
  const d = tmp(); const fake = tmp(); const agent = join(fake, 'eln');
  writeFileSync(agent, `#!/bin/sh\nprintf '# x' > made.md\nprintf '{"reply":"ok"}\\n'\n`); chmodSync(agent, 0o755);
  const path = process.env.PATH;
  _resetBwrapPathCacheForTesting(null);
  try {
    process.env.PATH = `${fake}:${path}`;
    let started = false;
    const made = await plainDraft(ctxFor(d), 'Write a document', { brain: async (prompt, cwd) => {
      started = true;
      return confinedNativeBrain(prompt, cwd);
    } });
    expect(made.outcome).toBe('failed');
    expect(started).toBe(true);
    expect(String(made.result)).toContain('maker refused before start: no write wall');
    expect((made.evidence as Record<string, unknown>)['write-wall']).toBe('ran without the write wall: bwrap is not installed');
  } finally { process.env.PATH = path; _resetBwrapPathCacheForTesting(); }
});

test('acp:claude without a model is recognized as an outside program', () => {
  setUserConfigOverlay((config) => ({ ...config, llm: { ...config.llm, provider: 'acp:claude', model: undefined } }));
  try {
    expect(outsideProgramChosen()).toBe('Claude Code is a separate program that keeps its own sign-in');
  } finally { setUserConfigOverlay(null); }
});

test('unsupported systems and external programs run with a note', async () => {
  if (process.platform === 'win32') return;
  const d = tmp(); const fake = tmp();
  writeFileSync(join(fake, 'eln'), `#!/bin/sh\nprintf '# x' > made.md\nprintf '{"reply":"ok"}\\n'\n`); chmodSync(join(fake, 'eln'), 0o755);
  const path = process.env.PATH;
  try {
    process.env.PATH = `${fake}:${path}`;
    for (const [wall, outside, note] of [
      [() => writeWallHere('win32'), () => null, 'this system has none'],
      [() => ({ wrap: (argv: readonly string[]) => [...argv] }), () => 'Claude is a separate program that keeps its own sign-in', 'Claude is a separate program that keeps its own sign-in'],
      [() => ({ wrap: (argv: readonly string[]) => [...argv] }), () => 'agy is a separate program that keeps its own sign-in', 'agy is a separate program that keeps its own sign-in'],
    ] as const) {
      const made = await plainDraft(ctxFor(d), 'Write a document', { brain: makeConfinedNativeBrain({ wall, outside }) });
      expect(made.outcome).toBe('done');
      expect((made.evidence as Record<string, unknown>)['write-wall']).toBe(`ran without the write wall: ${note}`);
      rmSync(join(d, 'w', 'made.md'));
    }
  } finally { process.env.PATH = path; }
});

test('a maker that ends on an error is quoted with what happened, not with the code around it', () => {
  expect(spokenError('760 |     a();\n761 |     throw new Error(\n                ^\nerror: the sign-in ran out\n      at x (y.ts:1:2)\n')).toBe('the sign-in ran out');
  expect(spokenError('720 |   write(\n        ^\nEROFS: read-only file system, open \'/x\'\n   errno: -30')).toBe("EROFS: read-only file system, open '/x'");
  expect(spokenError('  plain words\nand more ')).toBe('plain words\nand more');
});
