// bunfig.toml in the fresh PTY cwd preloads this in both the CLI and its separately spawned REPL.
// Install the closed transport before importing any application module that can capture fetch.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeFetchDevice } from '../../src/ux-sim/fake-fetch.js';

const root = process.env.HOME!;
if (!process.env.ELANOUS_UX_SIM_RUN_ID || root !== process.env.ELANOUS_STATE_DIR || realpathSync(root) !== process.cwd()) {
  throw Error('Next soak requires an isolated PTY');
}
const child = process.argv[1]?.endsWith('/fast-repl-child.ts');
const record = (data: object) => appendFileSync(join(root, 'wire.jsonl'), JSON.stringify({ pid: process.pid, ...data }) + '\n');
const burst = Number(process.env.ELANOUS_SOAK_BURST);
let turn = 0;

interface WireItem {
  role?: string;
  type?: string;
  content?: { text?: string }[];
  call_id?: string;
  output?: string;
}

createFakeFetchDevice([{
  method: 'POST', url: 'https://chatgpt.com/backend-api/codex/responses',
  async response({ body }) {
    if (!child || !body) throw Error('Unexpected Codex request outside the Next REPL');
    const { input } = JSON.parse(body) as { input: WireItem[] };
    // Only the current human envelope counts. Planner and summary requests can quote many older markers.
    const last = input.slice().reverse().find(item => item.role === 'user')?.content?.[0]?.text;
    const marker = last?.match(/^<human [^>]+>\n(SOAK-\d+!)\n<\/human>$/)?.[1];
    const tail = input.at(-1);
    const result = tail?.type === 'function_call_output';
    if (marker && !result) turn++;
    record({
      chars: body.length, sha256: createHash('sha256').update(body).digest('hex'),
      marker, turn, result, previous: body.match(/ACK-\d+!/g)?.at(-1),
      toolOK: result && tail.call_id === 'call_soak_' + turn && String(tail.output).includes('SOAK-READ-OK'),
    });

    // Release only after the PTY has observed the second submission in the queue.
    if (marker && turn === 1) {
      const deadline = Date.now() + 30_000;
      while (!existsSync(join(root, 'release'))) {
        if (Date.now() > deadline) throw Error('Timed out waiting for the queued input');
        await Bun.sleep(40);
      }
    }
    const events: object[] = [];
    if (marker && !result && (turn === burst || turn === burst + 24)) {
      // Grow live history AFTER the turn-start trim. The real Read dispatcher returns the fixture file.
      // The single-delta pilot stalled during concurrent runs. Keep the same 252,000 characters
      // across 21 streamed frames so the PTY can drain while the provider is still writing.
      for (let i = 0; i < 21; i++) {
        events.push({ type: 'response.output_text.delta', delta: ('z'.repeat(79) + '\n').repeat(150) });
      }
      events.push({ type: 'response.output_item.done', item: {
        type: 'function_call', call_id: 'call_soak_' + turn, name: 'Read',
        arguments: JSON.stringify({ file_path: join(root, 'sample.txt') }),
      } });
    } else {
      const delta = marker ? ('x'.repeat(79) + '\n').repeat(150) + '\nACK-' + turn + '!' : 'Synthetic summary.';
      events.push({ type: 'response.output_text.delta', delta });
    }
    const encoder = new TextEncoder();
    let index = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (index === events.length) {
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
          return;
        }
        if (index > 0) await Bun.sleep(30);
        controller.enqueue(encoder.encode('data: ' + JSON.stringify(events[index++]) + '\n\n'));
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  },
}]);

if (child) {
  record({ session: process.argv[2] });
  if (process.env.ELANOUS_SOAK_MUTATION === '1') {
    // Mutate the one guard constructor in memory. Keep automatic session compaction and input trimming.
    Bun.plugin({ name: 'remove-runTurn-guard', setup(build) {
      build.onLoad({ filter: /\/session\/chat\.ts$/ }, ({ path }) => {
        const source = readFileSync(path, 'utf8');
        const edge = "meta.source === 'tui' && provider.name === 'openai-codex'\n      ? createRequestSizeGuard(";
        if (source.split(edge).length !== 2) throw Error('runTurn guard changed');
        record({ removed: true });
        return { contents: source.replace(edge, 'false ? createRequestSizeGuard('), loader: 'ts' };
      });
    } });
  }
  // The shell keeps its test-mode background fences. Only the isolated REPL selects the real serializer.
  delete process.env.ELANOUS_TEST_FAKE_LLM;
  delete process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER;
  process.env.ELANOUS_LLM_MODE = 'real';
}
const { installCodexOwnerTestWorld } = await import('./codex-owner-test-world.js');
installCodexOwnerTestWorld(root, 'mirror');
