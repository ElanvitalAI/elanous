// WEAVE-PLAY-LLM-CASSETTE: CLI entry in an isolated universe, fake brain at the recording boundary.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import type { LLMProvider } from '../../../llm/types.js';
import { assumptionsPath } from '../../../nexus/api/weave-play-api.js';
import { simCli } from '../../in-process-cli.js';
import { recordLlmCassette } from '../../sim-llm-record.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-LLM-CASSETTE',
  title: 'CLI Play stubs missing recordings, replays recorded bytes and refuses invalid requests',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'universe');
    const file = join(ctx.universeRoot, 'weave-play-demo.yaml');
    mkdirSync(root, { recursive: true });
    const fixture = join(import.meta.dir, '../../../graph-v2/play/fixtures/weave-play-demo.yaml');
    const yaml = readFileSync(fixture, 'utf8').replace('ok: approve-post', 'ok: notify');
    writeFileSync(file, yaml);
    writeFileSync(file.replace(/\.yaml$/, '.play.yaml'), `apiVersion: elanous.dev/simkit-assumptions/v1\ngraph: weave-play-demo\ndefault: basic\nsets:\n  - name: basic\n    llm: replay\n    trigger: { url: 'https://example.test/post/1', text: 'A post worth reading' }\n    stubs:\n      extract.item@1: { result: { text: 'page 1: three facts about it' } }\n`);
    const cli = (flags: string[] = [], stateRoot = root) => simCli(['--config-dir', stateRoot, 'graph', 'play', file, ...flags], {
      mode: 'spawn', allowPaths: [['graph', 'play']], stateRoot,
    });
    const missing = await cli();
    const missingJson = JSON.parse(missing.stdout);
    let calls = 0;
    const provider: LLMProvider = { name: 'scene-brain', defaultModel: 'scene', available: () => true,
      async *chat() { calls++; yield 'Recorded café\nline two'; } };
    const cassettePath = join(dirname(assumptionsPath('weave-play-demo', { root })), 'weave-play-demo.llm.json');
    const nodeId = 'make';
    const recorded = await recordLlmCassette({ cassettePath, provider, wallNow: () => new Date('2026-01-01T00:00:00.000Z'), calls: [{ nodeId, messages: [{ role: 'user', content: 'summary\nA post worth reading\n"page 1: three facts about it"' }] }] });
    const replay = await cli();
    const replayJson = JSON.parse(replay.stdout);
    const again = await cli();
    const concurrent = await Promise.all([cli(), cli()]);
    const response = (s: string) => JSON.parse(s).play?.outputs?.[0]?.body;
    const interrupted = join(`${cassettePath}.records`, 'interrupted.tmp');
    writeFileSync(interrupted, '{broken');
    const afterCut = await cli();
    rmSync(interrupted);
    const recordFiles = readdirSync(`${cassettePath}.records`).filter(name => name.endsWith('.json'));
    const entryPath = join(`${cassettePath}.records`, recordFiles[0]!);
    const savedEntry = readFileSync(entryPath, 'utf8');
    writeFileSync(entryPath, '{broken');
    const broken = await cli();
    writeFileSync(entryPath, savedEntry);
    const restored = await cli();
    const refused = [];
    for (const [flag, value, reason] of [['--universe', 'test', 'universe-refused'], ['--from', 'no-such-node', 'unknown-node'], ['--edges', '100000', 'edge-count-over-cap']]) {
      const isolated = join(ctx.universeRoot, `refusal-${flag.slice(2)}`);
      mkdirSync(isolated);
      const result = await cli([flag!, value!], isolated);
      const messages = result.stderr.trim().split('\n').filter(line => line.startsWith('graph play:'));
      const playRoot = join(isolated, 'weave-play');
      const graphStore = join(isolated, 'graph-publish');
      refused.push({ exit: result.exitCode, reason: messages.length === 1 && messages[0]!.startsWith(`graph play: ${reason}:`), noPlay: !existsSync(playRoot), unchanged: !existsSync(graphStore), stdout: result.stdout });
    }
    const actual = { missingExit: missing.exitCode, missing: missingJson.play?.llmCalls, replayExit: replay.exitCode, replay: replayJson.play?.llmCalls, text: replayJson.play?.outputs?.[0]?.body, recorded: recorded.results[0]?.text, calls, repeated: [response(again.stdout), ...concurrent.map(r => response(r.stdout)), response(afterCut.stdout), response(restored.stdout)], recordCount: recordFiles.length, brokenStatus: JSON.parse(broken.stdout).play?.status, refused };
    const refusal = { exit: 1, reason: true, noPlay: true, unchanged: true, stdout: '' };
    const expected = { missingExit: 0, missing: { replayed: 0, stubbed: 1, live: 0 }, replayExit: 0, replay: { replayed: 1, stubbed: 0, live: 0 }, text: 'Recorded café\nline two', recorded: 'Recorded café\nline two', calls: 1, repeated: ['Recorded café\nline two', 'Recorded café\nline two', 'Recorded café\nline two', 'Recorded café\nline two', 'Recorded café\nline two'], recordCount: 1, brokenStatus: 'failed', refused: [refusal, refusal, refusal] };
    ctx.recorder.event('graph.cassette-cli', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'cassette CLI mismatch', diff: JSON.stringify({ actual, expected }) };
  },
}];
