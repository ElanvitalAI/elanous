// LIVE-EYES-SMALL-PRINT — Small print is read from one sharp picture, never guessed from the stream.
// Drives the real product code (SharpReadingCoordinator + readExactFromPicture + needsSharpReading)
// against fake devices (clock, microphone/question, live service stream, covered sharp picture, existing agent).
import assert from 'node:assert/strict';
import { SharpReadingCoordinator } from '../../../../apps/pwa/src/lib/live-eyes/sharp.js';
import type { AgentPictureReader, ExactPictureInput } from '../../../live-eyes/exact.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FAKE_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LIVE-EYES-SMALL-PRINT',
    title: 'Small print is read from one sharp picture, never guessed from the stream',
    async run(ctx) {
      let nowMs = Date.UTC(2026, 11, 29, 10, 15, 0) + (ctx.seed % 10); // not-policy: deterministic fake clock per seed
      const fakeClock = () => nowMs;

      const voices: string[] = [];
      const cards: Array<string | null> = [];
      let captureCalls = 0;
      let agentCalls = 0;

      // Fake devices: controlled per-step by the scenario.
      let nextPicture: ExactPictureInput | null = null;
      let nextAgentResult: { readable: boolean; words?: string } = { readable: false };

      const readWithAgent: AgentPictureReader = async () => {
        agentCalls++;
        return nextAgentResult;
      };

      const coordinator = new SharpReadingCoordinator({
        now: fakeClock,
        callbacks: {
          onVoice: (text) => voices.push(text),
          onCard: (text) => cards.push(text),
        },
        capturePicture: async () => {
          captureCalls++;
          if (!nextPicture) return { ok: false, reason: 'capture-failed' };
          return { ok: true, picture: nextPicture };
        },
        readWithAgent,
      });

      try {
        // U1 + C1: 12-pixel line on made-up shop page; live service offers an invented line.
        voices.length = 0;
        cards.length = 0;
        nowMs += 1000;
        nextPicture = {
          mime: 'image/png',
          bytes: FAKE_PNG,
          capturedAtMs: nowMs + 250,
          windowId: 'shop-checkout-1',
          windowLabel: 'Shop Checkout',
        };
        nextAgentResult = {
          readable: true,
          words: 'Returns accepted within 14 days with receipt',
        };

        const c1 = await coordinator.ask({
          question: 'What does the 12-pixel line at the bottom say?',
          streamAnswer: 'Free shipping over $50',
          questionWindowId: 'shop-checkout-1',
          questionAtMs: nowMs,
        });

        assert.equal(c1.kind, 'sharp-read', `C1 expected sharp-read, got ${c1.kind}`);
        assert.equal(captureCalls, 1, `C1 expected 1 sharp capture, got ${captureCalls}`);
        assert.equal(agentCalls, 1, `C1 expected 1 agent read, got ${agentCalls}`);
        assert.deepEqual(
          voices,
          ['let me look closely', 'Returns accepted within 14 days with receipt'],
          `C1 voice mismatch: expected awaiting + exact words, got ${JSON.stringify(voices)}`,
        );
        assert.deepEqual(
          cards,
          ['let me look closely', 'Returns accepted within 14 days with receipt'],
          `C1 card mismatch: expected awaiting + exact words, got ${JSON.stringify(cards)}`,
        );
        assert.equal(
          voices.join(' ').includes('Free shipping over $50'),
          false,
          'U1/C1 voice must not repeat invented live-stream line',
        );
        ctx.recorder.step('C1-U1-readable-sharp-picture');

        // C2: Sharp picture cannot be read either — voice says so and names no words.
        voices.length = 0;
        cards.length = 0;
        nowMs += 2000;
        nextPicture = {
          mime: 'image/png',
          bytes: FAKE_PNG,
          capturedAtMs: nowMs + 200,
          windowId: 'shop-checkout-1',
          windowLabel: 'Shop Checkout',
        };
        nextAgentResult = { readable: false, words: 'All sales final' };

        const c2 = await coordinator.ask({
          question: 'Read the small print under the total',
          streamAnswer: 'All sales final',
          questionWindowId: 'shop-checkout-1',
          questionAtMs: nowMs,
        });

        assert.equal(c2.kind, 'unreadable', `C2 expected unreadable, got ${c2.kind}`);
        if (c2.kind === 'unreadable') {
          assert.equal(c2.exactWords, null, 'C2 expected exactWords=null');
        }
        assert.deepEqual(
          voices,
          ['let me look closely', 'I cannot read that clearly from the sharp picture either.'],
          `C2 voice mismatch: got ${JSON.stringify(voices)}`,
        );
        assert.deepEqual(
          cards,
          ['let me look closely', 'Could not read the sharp picture clearly.'],
          `C2 card mismatch: got ${JSON.stringify(cards)}`,
        );
        assert.equal(
          voices.join(' ').includes('All sales final') || cards.join(' ').includes('All sales final'),
          false,
          'C2 must name no guessed/invented words when sharp picture is unreadable',
        );
        ctx.recorder.step('C2-unreadable-refuses-guess');

        // E1: Window changed between question and picture — answer says which moment it is from.
        voices.length = 0;
        cards.length = 0;
        const e1CaptureMs = Date.UTC(2026, 11, 29, 10, 15, 30);
        nextPicture = {
          mime: 'image/png',
          bytes: FAKE_PNG,
          capturedAtMs: e1CaptureMs,
          windowId: 'order-summary-2',
          windowLabel: 'Order Summary',
        };
        nextAgentResult = {
          readable: true,
          words: 'Total includes 10% VAT',
        };

        const e1 = await coordinator.ask({
          question: 'What is the exact total?',
          streamAnswer: '$99.00',
          questionWindowId: 'shop-checkout-1',
          questionAtMs: e1CaptureMs - 1000,
        });

        assert.equal(e1.kind, 'sharp-read', `E1 expected sharp-read, got ${e1.kind}`);
        assert.equal(
          voices.at(-1),
          'From Order Summary at 10:15:30 UTC: Total includes 10% VAT',
          `E1 expected moment+window prefix in voice, got ${voices.at(-1)}`,
        );
        assert.equal(
          cards.at(-1),
          'From Order Summary at 10:15:30 UTC: Total includes 10% VAT',
          `E1 expected moment+window prefix on card, got ${cards.at(-1)}`,
        );
        ctx.recorder.step('E1-window-changed-moment');

        // E2: Plain question takes no extra picture.
        voices.length = 0;
        cards.length = 0;
        const capturesBeforeE2 = captureCalls;
        const agentCallsBeforeE2 = agentCalls;
        const e2 = await coordinator.ask({
          question: 'what colour is this button',
          streamAnswer: 'Blue',
          questionWindowId: 'order-summary-2',
        });

        assert.equal(e2.kind, 'plain-stream', `E2 expected plain-stream, got ${e2.kind}`);
        assert.equal(e2.pictureTaken, false, 'E2 expected pictureTaken=false');
        assert.equal(captureCalls, capturesBeforeE2, 'E2 must take no extra picture');
        assert.equal(agentCalls, agentCallsBeforeE2, 'E2 must not call sharp agent');
        assert.deepEqual(voices, ['Blue'], `E2 expected plain stream voice, got ${JSON.stringify(voices)}`);
        assert.deepEqual(cards, [], 'E2 expected no sharp card');
        ctx.recorder.step('E2-plain-question-no-picture');

        ctx.recorder.event('simkit.metric', {
          tasks: 4,
          completed: 4,
          hints: 0,
          calls: agentCalls,
          costUsd: 0,
          timeMs: 3000, // not-policy: synthetic fake-clock span
        });

        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return simWorldFailure(message, message);
      }
    },
  },
];
