// HQ-STATE-HUB-V1-FU — views.ts matchesPreviousEnd probe reads (<=4 KiB) are counted in stats.bytesRead
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { elsSocketPath } from '../../../els/protocol.js';
import { liveHqGatePolicy } from '../../../kit/hq-query-gate/index.js';
import { createViews } from '../../../kit/hq-query-gate/views.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

function makeLine(seq: number, padBytes = 0): string {
  const pad = padBytes > 0 ? 'x'.repeat(padBytes) : '';
  return JSON.stringify({ at: seq, pad }) + '\n';
}

async function runHqStateHubV1Fu(ctx: SimWorldScenarioContext) {
  // Unix domain sockets have a ~107-byte path limit; keep stateDir short while still cleaning up.
  const base = ctx.universeRoot.length <= 60 ? ctx.universeRoot : mkdtempSync(join(tmpdir().length > 60 ? '/tmp' : tmpdir(), `hub-fu-s${ctx.seed}-`));
  const stateDir = join(base, 'state');
  mkdirSync(join(stateDir, 'els'), { recursive: true });
  mkdirSync(join(stateDir, 'cos'), { recursive: true });

  const prevStateDir = process.env.ELANOUS_STATE_DIR;
  const prevStateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = stateDir;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';

  const socketServer = Bun.listen({
    unix: elsSocketPath(),
    socket: {
      data(s) {
        s.end(JSON.stringify({ exitCode: 0, message: JSON.stringify({ workspaces: [], tabs: [], panes: [] }) }) + '\n');
      },
    },
  });

  const feed = join(stateDir, 'cos', 'intake.jsonl');
  const views = createViews(() => liveHqGatePolicy(join(stateDir, 'missing.yaml')));

  try {
    // 1. Initial read: small file (<= 4 KiB)
    const initial = makeLine(1, 80);
    const initialBytes = Buffer.byteLength(initial);
    writeFileSync(feed, initial);

    const r0 = await views.read({ query: 'side-ls', fresh: true });
    if (r0.kind !== 'answered') return simWorldFailure(`initial side-ls failed: ${r0.kind}`);
    const afterInitial = views.stats.bytesRead;
    if (afterInitial !== initialBytes) {
      return simWorldFailure(`initial bytesRead expected ${initialBytes}, got ${afterInitial}`);
    }

    // 2. Append when old.size <= 4096: probe reads old.size bytes + delta bytes
    const appendSmall = makeLine(2, 30);
    const appendSmallBytes = Buffer.byteLength(appendSmall);
    appendFileSync(feed, appendSmall);

    const r1 = await views.read({ query: 'side-ls', fresh: true });
    if (r1.kind !== 'answered') return simWorldFailure(`small-append side-ls failed: ${r1.kind}`);
    const delta1 = views.stats.bytesRead - afterInitial;
    const expectedDelta1 = initialBytes + appendSmallBytes;
    if (delta1 !== expectedDelta1) {
      return simWorldFailure(`small-append bytesRead delta expected ${expectedDelta1} (probe ${initialBytes} + delta ${appendSmallBytes}), got ${delta1}`);
    }
    const afterSmallAppend = views.stats.bytesRead;

    // 3. Grow past 4096 bytes, then append again: probe is capped at 4096 bytes (4 KiB)
    const growChunk = makeLine(3, 5000);
    const growChunkBytes = Buffer.byteLength(growChunk);
    const sizeBeforeGrow = initialBytes + appendSmallBytes;
    appendFileSync(feed, growChunk);

    const r2 = await views.read({ query: 'side-ls', fresh: true });
    if (r2.kind !== 'answered') return simWorldFailure(`grow side-ls failed: ${r2.kind}`);
    const delta2 = views.stats.bytesRead - afterSmallAppend;
    const expectedDelta2 = sizeBeforeGrow + growChunkBytes;
    if (delta2 !== expectedDelta2) {
      return simWorldFailure(`grow bytesRead delta expected ${expectedDelta2} (probe ${sizeBeforeGrow} + delta ${growChunkBytes}), got ${delta2}`);
    }
    const afterGrow = views.stats.bytesRead;

    const appendLarge = makeLine(4, 40);
    const appendLargeBytes = Buffer.byteLength(appendLarge);
    appendFileSync(feed, appendLarge);

    const r3 = await views.read({ query: 'side-ls', fresh: true });
    if (r3.kind !== 'answered') return simWorldFailure(`capped-probe side-ls failed: ${r3.kind}`);
    const delta3 = views.stats.bytesRead - afterGrow;
    const expectedDelta3 = 4096 + appendLargeBytes;
    if (delta3 !== expectedDelta3) {
      return simWorldFailure(`capped-probe bytesRead delta expected ${expectedDelta3} (probe 4096 + delta ${appendLargeBytes}), got ${delta3}`);
    }
    const afterCapped = views.stats.bytesRead;

    // 4. Truncate + rewrite to a larger size: probe reads 4096 bytes, mismatches, then full tail read occurs
    const rewritten = makeLine(99, 5300);
    const rewrittenBytes = Buffer.byteLength(rewritten);
    writeFileSync(feed, rewritten);

    const r4 = await views.read({ query: 'side-ls', fresh: true });
    if (r4.kind !== 'answered') return simWorldFailure(`rewrite side-ls failed: ${r4.kind}`);
    const delta4 = views.stats.bytesRead - afterCapped;
    const expectedDelta4 = 4096 + rewrittenBytes;
    if (delta4 !== expectedDelta4) {
      return simWorldFailure(`rewrite bytesRead delta expected ${expectedDelta4} (probe 4096 + full ${rewrittenBytes}), got ${delta4}`);
    }

    ctx.recorder.event('hq-state-hub-v1-fu.bytes-read', {
      initialBytes,
      delta1,
      delta2,
      delta3,
      delta4,
      totalBytesRead: views.stats.bytesRead,
    });
    return { ok: true } as const;
  } finally {
    views.close();
    socketServer.stop(true);
    if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevStateDir;
    if (prevStateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = prevStateSource;
    if (base !== ctx.universeRoot) rmSync(base, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-STATE-HUB-V1-FU',
    title: 'views.ts matchesPreviousEnd probe reads (<=4 KiB) are counted in stats.bytesRead',
    run: runHqStateHubV1Fu,
  },
];
