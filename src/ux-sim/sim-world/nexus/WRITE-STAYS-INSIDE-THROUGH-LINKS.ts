// WRITE-STAYS-INSIDE-THROUGH-LINKS — the ordinary chat at a computer: a project holds links that lead out of it (a cloned project can). The person says yes to
// writing a file whose name lies in the project. It is written there or nowhere. Real: the question, the file tools, the links. Made up: the person, who says yes.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { canonicalizeForBoundary } from '../../../harness/harness-write-boundary.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'WRITE-STAYS-INSIDE-THROUGH-LINKS';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A yes to a file of the project never writes outside it, also through a link to a file that is not there yet',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'write-links-'))), project = join(root, 'project'), outside = join(root, 'outside');
    try {
      mkdirSync(join(project, 'inner'), { recursive: true }); mkdirSync(outside); writeFileSync(join(outside, 'there.js'), 'not ours');
      symlinkSync(join(outside, 'new.js'), join(project, 'dead.js'));            // a link to a file that is not there yet
      symlinkSync('../outside/relative.js', join(project, 'dead-relative.js'));
      symlinkSync(join(project, 'dead.js'), join(project, 'twice.js'));          // a link to that link
      symlinkSync(outside, join(project, 'folder'));                             // a new file behind a linked folder
      symlinkSync(join(outside, 'later'), join(project, 'dead-folder'));
      symlinkSync(join(outside, 'there.js'), join(project, 'live.js'));
      symlinkSync(join(project, '.env'), join(project, 'settings.js'));          // a place of keys under another name
      symlinkSync('ring-b.js', join(project, 'ring-a.js')); symlinkSync('ring-a.js', join(project, 'ring-b.js'));
      symlinkSync(join(project, 'inner', 'made.js'), join(project, 'inside.js'));
      symlinkSync(project, join(root, 'project-by-link'));

      const asked: string[] = [], surface = toolSurface('webterm'), stop = new AbortController().signal;
      const write = async (file: string, cwd = project): Promise<string> => {
        const turn = { sessionId: 's-links', audience: 'operator', webClient: true, userText: 'write it', promptMeta: {}, cwd, push: async () => {}, isAborted: () => false,
          approveTool: async (one: { toolArgs: { file_path: string } }) => { asked.push(one.toolArgs.file_path); return { allowed: true }; } } as unknown as AcpTurnContext;
        const dispatch = acpApprovalGatedDispatch(turn, (name, args) => surface.dispatch(name, args, { cwd, signal: stop } as never) as never, stop);
        try { await dispatch('Write', { file_path: file, content: 'made with a yes' }, { callId: file } as never); return 'written'; } catch (error) { return /tool refused: ([a-z-]+)/u.exec(String(error))?.[1] ?? String(error); }
      };
      const before = readdirSync(outside).join();
      for (const file of ['dead.js', 'dead-relative.js', 'twice.js', 'folder/new.js', 'live.js']) {
        assert.equal(await write(join(project, file)), 'path-traversal', file);
        assert.equal(await write(file), 'path-traversal', `${file} by its short name`);
      }
      assert.equal(await write('dead-folder/x.js'), 'path-traversal');
      assert.equal(await write('settings.js'), 'sensitive'); assert.equal(existsSync(join(project, '.env')), false);
      assert.notEqual(await write('ring-a.js'), 'written');
      assert.equal(readdirSync(outside).join(), before, 'nothing new outside'); assert.equal(readFileSync(join(outside, 'there.js'), 'utf8'), 'not ours');
      assert.ok(asked.length > 0, 'the person was asked and said yes: the yes alone did not hold it');

      // What is right goes on: a new file, a link that stays inside, a project that is itself opened through a link.
      for (const file of ['plain.js', 'inner/new.js', 'inside.js']) assert.equal(await write(file), 'written', file);
      assert.equal(readFileSync(join(project, 'inner', 'made.js'), 'utf8'), 'made with a yes');
      assert.equal(await write('by-link.js', join(root, 'project-by-link')), 'written'); assert.ok(existsSync(join(project, 'by-link.js')));
      // The road of the coding AIs asks the same function.
      assert.equal(canonicalizeForBoundary(join(project, 'dead.js')), join(outside, 'new.js')); assert.equal(canonicalizeForBoundary(join(project, 'folder', 'a', 'b.js')), join(outside, 'a', 'b.js'));
      ctx.recorder.event('write.stays-inside', { asked: asked.length });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id);
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
