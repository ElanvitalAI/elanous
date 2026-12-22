import { writeFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideGraphApproval, runGraph, type GraphRunOptions } from '../../../graph-runner/runner.js';
import { sendShowcaseLink } from '../../../video-pipeline/telegram-video-sender.js';
import { releaseShowcase } from '../../../../scripts/release-loop/release-showcase.js';
import type { GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { cleanReview } from '../supervisors/GOAL-MOTION-RELEASE-FILM-AV-GATE-PROOF.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-MOTION-RELEASE-TAIL',
  title: 'Published features reach OP once, privately, without gating the release',
  run: ctx => runRelease(ctx, false),
}];

export async function runRelease(ctx: SimWorldScenarioContext, partial: boolean): Promise<SimWorldScenarioOutcome> {
    const root = mkdtempSync(join(tmpdir(), 'showcase-world-'));
    const version = '1.2.3';
    const expected = ['Export project canvases as PNG images', 'Open drafts from result cards', 'View GLB files in the 3D viewer'];
    const section = partial ? 'What you get' : 'Behavior changes';
    const notes = '# 1.2.3\n## ' + section + '\n- Export project canvases as PNG images.\n- Open drafts from result cards.\n- View GLB files in the 3D viewer.\n## Internal\n- Choose AI providers';
    const out = join(root, 'release', version, 'prepared');
    const commit = 'a'.repeat(40);
    const link = 'https://storage.invalid/private?signature=synthetic';
    const messages: Array<{ chat_id: string; text: string; protect_content: boolean }> = [];
    const uploads: number[] = [];
    const results: Awaited<ReturnType<typeof releaseShowcase>>[] = [];
    const send = (url: string) => sendShowcaseLink(url, {
      NODE_ENV: 'test', TELEGRAM_OP_CHAT_ID: '123', TELEGRAM_OP_BOT_TOKEN: 'fixture', TELEGRAM_API_BASE: 'https://transport.invalid',
    }, async (target, init) => {
      if (!String(target).endsWith('/sendMessage')) throw new Error('Unexpected transport');
      messages.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    });
    const store = async (data: Buffer, ttl: number) => {
      uploads.push(data.length);
      if (!ttl || !data.includes('mdat')) throw new Error('Invalid private upload');
      return link;
    };
    try {
      writeFileSync(join(root, 'release.md'), notes);
      const graph = join(import.meta.dir, '../../../../graphs/release/release-loop.yaml');
      const options: GraphRunOptions = {
        quiet: true, input: { version, previousVersion: '1.2.2', cutSha: 'a'.repeat(40), candidatePath: 'fixture:showcase' },
        deps: { root, runBash: async (command, opts) => {
          const event = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as GraphContext;
          const id = event.nodeId;
          const reply = (output: unknown) => ({ exitCode: 0, stdout: JSON.stringify(output) + '\n', stderr: '' });
          if (id === 'auto-approve') return reply({ outcome: 'fail' });
          if (id === 'publish' && command.includes('scripts/release-loop/publish-node.ts')) {
            const child = Bun.spawnSync([process.execPath, join(import.meta.dir, 'fixtures/showcase-publish.ts'), partial ? 'partial' : 'ok'], {
              cwd: root, env: { HOME: root, TMPDIR: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root), ELANOUS_GRAPH_CONTEXT: opts.env!.ELANOUS_GRAPH_CONTEXT! },
            });
            if (!child.success) throw new Error(child.stderr.toString() + child.stdout.toString());
            return { exitCode: 0, stdout: child.stdout.toString(), stderr: '' };
          }
          if (id === 'release-showcase' && command.includes('scripts/release-loop/release-showcase.ts')) {
            // A CPU-only test host may lack FFmpeg. The fixture provider still requires all three distinct rendered frames.
            const encode = Bun.which(process.env.ELANOUS_FFMPEG_BIN || 'ffmpeg') ? undefined : (dir: string) => {
              const frames = [0, 1, 2].map(i => readFileSync(join(dir, i + '.png')).toString('base64'));
              if (new Set(frames).size !== 3) throw new Error('Missing feature frames');
              return readFileSync(join(import.meta.dir, 'fixtures/higgsfield.mp4'));
            };
            ctx.recorder.event('showcase.encoder', { provider: encode ? 'fixture' : 'ffmpeg' });
            const ports = { root, store, send, encode, review: { measure: async () => [], perceiveAv: cleanReview } };
            const success = await releaseShowcase(event, ports);
            results.push(success);
            const empty = { ...event, outputs: { ...event.outputs, publish: { ...event.outputs.publish, showcaseFeatures: [] } } };
            results.push(await releaseShowcase(empty, ports));
            results.push(await releaseShowcase(event, { ...ports, encode() { throw new Error('encoder unavailable'); } }));
            results.push(await releaseShowcase(event, { ...ports, maxSeconds: 0 }));
            return reply(success);
          }
          if (id === 'pending') return reply({ outcome: 'legacy', verdict: 'legacy', reason: 'prep-body-pending', receiptPath: '' });
          const outcome = id === 'gate-cutover-switch' ? 'legacy' : id === 'desktop-win-sign' ? 'partial' : 'ok';
          return reply({ outcome, verdict: 'pass', summary: 'fixture',
            ...(id === 'cutoff' && { cutoff: { sha: 'a'.repeat(40) } }),
            ...(id === 'cut-branch' && { commit }),
            ...(id === 'prepare' && { commit, out }),
            ...(id === 'docs' && { branch: 'release-docs/' + version, notes: 'release.md' }) });
        } },
      };
      let state = await runGraph(graph, options);
      for (const node of partial ? ['approve-publish', 'approve-continue'] : ['approve-publish']) {
        if (state.pending?.nodeId !== node) break;
        decideGraphApproval(state.graphId, state.runId, 'approved', 'fixture', root);
        state = await runGraph(graph, { quiet: true, deps: options.deps, resumeRunId: state.runId });
      }
      ctx.recorder.event('showcase.release', { status: state.status, uploads, messages, results });
      const row = JSON.parse(String(state.nodes.find(node => String(node.output).includes('"features"'))?.output ?? '{}'));
      if (state.status !== 'done' || results[0]?.path.join() !== 's1,s2,s3,s4,s5,s6,s7,s8,s9,s10,done'
        || results.map(r => r.videos).join() !== '1,0,0,0' || uploads.length !== 1 || messages.length !== 1
        || messages[0]?.chat_id !== '123' || messages[0].text !== link || !messages[0].protect_content
        || JSON.stringify(state).includes(link) || results[0]?.features?.join() !== expected.join()
        || row.link !== link.split('?')[0] || results.slice(1).some(result => result.link)
        || state.path.includes('approve-continue') !== partial
        || !['no screen features', 'render failed', 'duration budget exceeded'].every((why, i) =>
          results[i + 1]?.outcome === 'ok' && results[i + 1]?.summary.endsWith(why)))
        return { ok: false, diff: JSON.stringify({ status: state.status, reason: state.reason, last: state.path.at(-2), results, uploads, messages: messages.length }) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
}
