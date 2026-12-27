import { writeFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createGraphEventBus } from '../../../graph-runner/graph-events.js';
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
}, {
  id: 'COREFIX-48588',
  title: 'Approved unknown publication reaches the release showcase',
  run: ctx => runRelease(ctx, true, false, true),
}];

export async function runRelease(ctx: SimWorldScenarioContext, partial: boolean, staged = false, unknown = false): Promise<SimWorldScenarioOutcome> {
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
    let unapproved: Awaited<ReturnType<typeof releaseShowcase>> | undefined;
    let showcasePublication: GraphContext['outputs'][string] | undefined;
    // Separate observation through the production storage and delivery defaults. The S3
    // service and HTTPS transport are the only substituted boundaries.
    const storageWrites: Array<{ bucket: unknown; key: string; bytes: number; options: unknown }> = [];
    const presigns: unknown[] = [];
    const outbound: Array<{ target: string; body: unknown }> = [];
    let defaultDelivery: Awaited<ReturnType<typeof releaseShowcase>> | undefined;
    const bus = createGraphEventBus();
    bus.registerType('release.published');
    const published: Array<Readonly<Record<string, unknown>> | undefined> = [];
    bus.subscribe(event => { if (event.type === 'release.published') published.push(event.data); });
    const send = (url: string, details: { title: string; durationSeconds: number; costUsd: number }) => sendShowcaseLink(url, {
      NODE_ENV: 'test', TELEGRAM_OP_CHAT_ID: '123', TELEGRAM_OP_BOT_TOKEN: 'fixture', TELEGRAM_API_BASE: 'https://transport.invalid',
    }, async (target, init) => {
      if (!String(target).endsWith('/sendMessage')) throw new Error('Unexpected transport');
      messages.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, result: { message_id: 7 } });
    }, details);
    const store = async (data: Buffer, ttl: number) => {
      uploads.push(data.length);
      if (!ttl || !data.includes('mdat')) throw new Error('Invalid private upload');
      return link;
    };
    try {
      writeFileSync(join(root, 'release.md'), notes);
      const graph = join(import.meta.dir, '../../../../graphs/release/release-loop.yaml');
      const options: GraphRunOptions = {
        quiet: true, eventBus: bus, input: { version, previousVersion: '1.2.2', cutSha: 'a'.repeat(40), candidatePath: 'fixture:showcase' },
        deps: { root, runBash: async (command, opts) => {
          const event = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as GraphContext;
          const id = event.nodeId;
          const reply = (output: unknown) => ({ exitCode: 0, stdout: JSON.stringify(output) + '\n', stderr: '' });
          if (id === 'auto-approve') return reply({ outcome: 'fail' });
          if (id === 'publish' && command.includes('scripts/release-loop/publish-node.ts')) {
            const child = Bun.spawnSync([process.execPath, join(import.meta.dir, 'fixtures/showcase-publish.ts'), unknown ? 'unknown' : partial ? 'partial' : 'ok'], {
              cwd: root, env: { HOME: root, TMPDIR: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root), ELANOUS_GRAPH_CONTEXT: opts.env!.ELANOUS_GRAPH_CONTEXT! },
            });
            if (!child.success) throw new Error(child.stderr.toString() + child.stdout.toString());
            return { exitCode: 0, stdout: child.stdout.toString(), stderr: '' };
          }
          if (id === 'release-showcase' && command.includes('scripts/release-loop/release-showcase.ts')) {
            showcasePublication = event.outputs.publish;
            // A host may have FFmpeg but lack the buffering needed for the
            // recipe's sparse frames and audio. Probe that combination before
            // choosing the existing fixture encoder, not merely the executable.
            const ffmpegBin = process.env.ELANOUS_FFMPEG_BIN || 'ffmpeg';
            const probe = spawnSync(ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-y',
              '-f', 'lavfi', '-i', 'color=black:s=32x32:r=0.1:d=30',
              '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.45,afade=t=out:d=0.45,volume=0.3,apad,atrim=duration=30',
              '-t', '30', '-r', '24', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+faststart', join(root, 'ffmpeg-probe.mp4')],
            { stdio: 'ignore', timeout: 15000 });
            // A CPU-only test host may lack FFmpeg. The fixture provider still requires all three distinct rendered frames.
            const encode = probe.status === 0 ? undefined : (dir: string) => {
              const frames = [0, 1, 2].map(i => readFileSync(join(dir, i + '.png')).toString('base64'));
              if (new Set(frames).size !== 3) throw new Error('Missing feature frames');
              return readFileSync(join(import.meta.dir, 'fixtures/higgsfield.mp4'));
            };
            ctx.recorder.event('showcase.encoder', { provider: encode ? 'fixture' : 'ffmpeg' });
            const ports = { root, store, send, encode, review: { measure: async () => [], perceiveAv: cleanReview } };
            const success = await releaseShowcase(event, ports);
            if (!unknown) {
              const originalClient = Bun.S3Client;
              const originalFetch = globalThis.fetch;
              const names = ['SHOWCASE_PRIVATE_BUCKET', 'TELEGRAM_OP_CHAT_ID', 'TELEGRAM_OP_BOT_TOKEN', 'TELEGRAM_API_BASE'] as const;
              const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
              try {
                process.env.SHOWCASE_PRIVATE_BUCKET = 'fixture-private';
                process.env.TELEGRAM_OP_CHAT_ID = '123';
                process.env.TELEGRAM_OP_BOT_TOKEN = 'fixture';
                process.env.TELEGRAM_API_BASE = 'https://transport.invalid';
                Bun.S3Client = class {
                  constructor(private config: { bucket: unknown }) {}
                  file(key: string) {
                    return {
                      write: async (data: Buffer, options: unknown) => { storageWrites.push({ bucket: this.config.bucket, key, bytes: data.length, options }); },
                      presign: (options: unknown) => { presigns.push(options); return link; },
                    };
                  }
                } as unknown as typeof Bun.S3Client;
                globalThis.fetch = (async (target: RequestInfo | URL, init?: RequestInit) => {
                  outbound.push({ target: String(target), body: init?.body ? JSON.parse(String(init.body)) : null });
                  return Response.json({ ok: true, result: { message_id: 7 } });
                }) as typeof fetch;
                defaultDelivery = await releaseShowcase(event, { root, encode, review: ports.review });
              } finally {
                Bun.S3Client = originalClient;
                globalThis.fetch = originalFetch;
                for (const name of names) {
                  if (previous[name] === undefined) delete process.env[name];
                  else process.env[name] = previous[name];
                }
              }
            }
            if (unknown) unapproved = await releaseShowcase({ ...event, outputs: { ...event.outputs, 'approve-continue': { outcome: 'pending' } } }, ports);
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
            ...(id === 'npm-publish' && { npm: staged ? 'staged-not-visible' : 'published' }),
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
        state = await runGraph(graph, { quiet: true, eventBus: bus, deps: options.deps, resumeRunId: state.runId });
      }
      ctx.recorder.event('showcase.release', { status: state.status, uploads, messages, results });
      const row = JSON.parse(String(state.nodes.find(node => String(node.output).includes('"features"'))?.output ?? '{}'));
      const failures: string[] = [];
      const reasons = ['no screen features', 'render failed', 'duration budget exceeded'];
      if (unknown) {
        const actual = results[0];
        const delivered = actual?.videos === 1 && actual.path.join() === 's1,s2,s3,s4,s5,s6,s7,s8,s9,s10,done'
          && actual.features.join() === expected.join() && uploads.length === 1 && messages.length === 1
          && messages[0]?.chat_id === '123' && messages[0]?.protect_content && messages[0]?.text === `Release ${version}\n30s · Review $0.00\n${link}`
          && row.link === link.split('?')[0] && !JSON.stringify(state).includes(link);
        if (!delivered) failures.push(`C1: expected one private OP video with three release features and S1-S10; observed videos=${actual?.videos}, features=${JSON.stringify(actual?.features)}, path=${actual?.path.join()}, uploads=${uploads.length}, messages=${messages.length}`);
        if (unapproved?.videos !== 0 || !unapproved.summary.endsWith('no verified stable publication'))
          failures.push(`E1 unapproved unknown: expected zero videos and no verified publication; observed ${JSON.stringify(unapproved)}`);
        for (let i = 0; i < reasons.length; i++) {
          const result = results[i + 1];
          if (result?.videos !== 0 || result.outcome !== 'ok' || !result.summary.endsWith(reasons[i]!))
            failures.push(`E1 ${reasons[i]}: expected zero videos, nonblocking and reason ${reasons[i]}; observed ${JSON.stringify(result)}`);
        }
        if (state.status !== 'done' || !state.path.includes('approve-continue') || showcasePublication?.outcome !== 'unknown' || !delivered || !state.path.includes('release-showcase'))
          failures.push(`U1: expected real graph unknown publish, approval, showcase and done with one video; observed status=${state.status}, publish=${showcasePublication?.outcome}, path=${state.path.join()}, videos=${actual?.videos}`);
        return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
      }
      const check = (ok: boolean, row: string, part: string, expected: unknown, observed: unknown) => {
        if (!ok) failures.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      };
      const actualStorage = storageWrites.map(({ bucket, key, bytes, options }) => ({ bucket, keyValid: /^showcase\/[0-9a-f-]+\.mp4$/.test(key), hasVideo: bytes > 0, options }));
      const expectedStorage = [{ bucket: 'fixture-private', keyValid: true, hasVideo: true, options: { acl: 'private', type: 'video/mp4' } }];
      check(JSON.stringify(actualStorage) === JSON.stringify(expectedStorage), 'C1', '실제 저장의 비공개 ACL', expectedStorage, actualStorage);
      const expectedPresigns = [{ expiresIn: 3600, method: 'GET' }];
      check(JSON.stringify(presigns) === JSON.stringify(expectedPresigns), 'C1', '한시적 GET 링크', expectedPresigns, presigns);
      const expectedOutbound = [{ target: 'https://transport.invalid/botfixture/sendMessage', body: { chat_id: '123', text: `Release ${version}\n30s · Review $0.00\n${link}`, protect_content: true, link_preview_options: { is_disabled: true } } }];
      check(JSON.stringify(outbound) === JSON.stringify(expectedOutbound) && defaultDelivery?.videos === 1, 'C1', 'OP 전용 전송 및 공개 게시 0', { outbound: expectedOutbound, videos: 1 }, { outbound, videos: defaultDelivery?.videos });
      const recipe = 's1,s2,s3,s4,s5,s6,s7,s8,s9,s10,done';
      const path = results[0]?.path.join();
      const privateExpected = { videos: 1, uploads: 1, messages: 1, chat: '123', text: `Release ${version}\n30s · Review $0.00\n${link}`, protected: true };
      const privateObserved = { videos: results[0]?.videos, uploads: uploads.length, messages: messages.length, chat: messages[0]?.chat_id, text: messages[0]?.text, protected: messages[0]?.protect_content };
      const privateOk = results[0]?.videos === 1 && uploads.length === 1 && messages.length === 1 && messages[0]?.chat_id === '123' && messages[0]?.text === privateExpected.text && !!messages[0]?.protect_content;
      check(path === recipe, 'C1', 'Showcase 레시피 S1~S10을 이번 판 발행 노트로 실행', recipe, path);
      check(privateOk, 'C1', '새 기능 영상 1편의 비공개 링크를 OP에게만 제공', privateExpected, privateObserved);
      const skipped = results.slice(1).map(r => r.videos);
      check(skipped.join() === '0,0,0', 'E1', '화면 기능 0·렌더 실패·예산 초과 시 영상 0', [0, 0, 0], skipped);
      const outcomes = results.slice(1).map(r => r.outcome);
      check(outcomes.join() === 'ok,ok,ok', 'E1', '화면 기능 0·렌더 실패·예산 초과 시 발행을 막지 않음', ['ok', 'ok', 'ok'], outcomes);
      check(reasons.every((why, i) => results[i + 1]?.summary.endsWith(why)), 'E1', '화면 기능 0·렌더 실패·예산 초과 시 사유 줄', reasons, results.slice(1).map(r => r.summary));
      check(path === recipe && privateOk && results[0]?.features?.join() === expected.join(), 'U1', '합성 발행 이벤트(발행 노트 화면 기능 3) 처리', { path: recipe, private: privateExpected, features: expected }, { path, private: privateObserved, features: results[0]?.features });
      check(state.status === 'done', 'C1', '발행 그래프 완료', 'done', state.status);
      check(published.length === (staged ? 0 : 1), 'C1', '발행 사건 수', staged ? 0 : 1, published.length);
      check(staged || published[0]?.version === version, 'C1', '발행 사건 버전', version, published[0]?.version);
      check(!Object.hasOwn(published[0] ?? {}, 'showcaseFeatures'), 'C1', '발행 사건 기능 정보 비공개', false, Object.hasOwn(published[0] ?? {}, 'showcaseFeatures'));
      check(!JSON.stringify(state).includes(link), 'C1', '그래프 상태 비공개 링크 제외', false, JSON.stringify(state).includes(link));
      check(results[0]?.features?.join() === expected.join(), 'C1', '발행 노트 화면 기능', expected, results[0]?.features);
      check(row.link === link.split('?')[0], 'C1', '비공개 링크 기록', link.split('?')[0], row.link);
      check(!results.slice(1).some(result => result.link), 'E1', '건너뛴 영상의 링크', false, results.slice(1).some(result => result.link));
      check(state.path.includes('approve-continue') === partial, 'C1', '부분 발행 승인 경로', partial, state.path.includes('approve-continue'));
      if (state.status !== 'done' || published.length !== (staged ? 0 : 1) || (!staged && published[0]?.version !== version) || Object.hasOwn(published[0] ?? {}, 'showcaseFeatures') || results[0]?.path.join() !== 's1,s2,s3,s4,s5,s6,s7,s8,s9,s10,done'
        || results.map(r => r.videos).join() !== '1,0,0,0' || uploads.length !== 1 || messages.length !== 1
        || messages[0]?.chat_id !== '123' || messages[0].text !== `Release ${version}\n30s · Review $0.00\n${link}` || !messages[0].protect_content
        || JSON.stringify(state).includes(link) || results[0]?.features?.join() !== expected.join()
        || row.link !== link.split('?')[0] || results.slice(1).some(result => result.link)
        || state.path.includes('approve-continue') !== partial
        || !['no screen features', 'render failed', 'duration budget exceeded'].every((why, i) =>
          results[i + 1]?.outcome === 'ok' && results[i + 1]?.summary.endsWith(why)))
        return { ok: false, diff: failures.join('\n') || `C1 발행 그래프 꼬리의 나머지 결과: expected complete release and private showcase, observed ${JSON.stringify({ status: state.status, reason: state.reason, last: state.path.at(-2), results, uploads, messages: messages.length })}` };
      if (failures.length) return { ok: false, diff: failures.join('\n') };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
}
