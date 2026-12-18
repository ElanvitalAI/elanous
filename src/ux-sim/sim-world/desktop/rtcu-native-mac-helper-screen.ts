// RTCU-NATIVE-MAC-HELPER-SCREEN — test universe: a scripted line child that answers the `frame` and `permissions`
// ops like the Swift helper (apps/desktop/native/mac-hand · Capture.swift ⊕ SecureMask.swift) drives the real
// lineHelper('macos').frame / screenPermissions: a focused password field → one masked area in the screen ledger's
// shape · the field cannot be judged → frame_held (no path) · a stale grant → staleGrant ⊕ permission_screen ·
// normal → path ⊕ sha256 · a reply that breaks the frame contract (pixels on stdout, size past maxEdge, a path
// outside the helper's directory, a masked rect outside the frame) → bad_frame_reply. No real helper, no capture,
// no input, no network. The real Swift process is proven in apps/desktop/src/mac-hand-helper.process.test.ts
// (fake screen boundary) and on mbpo (seat-state/OP/evidence/20261218/machelper/screen-mbpo.log).
import { PassThrough } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { frameReply, lineHelper, type LineChild } from '../../../../apps/desktop/src/computer-use-engine.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

type Fields = Record<string, unknown>;
/** What the scripted helper sees: the focused field's state and the screen grant. */
export type ScreenCase = 'password' | 'unjudged' | 'stale' | 'clear';
/** Seeded mutations that must turn the scene RED. */
export type MacScreenMutation =
  | 'held-leaks'      // the helper exports a frame although it could not judge the focused field
  | 'unmasked'        // the helper forgets to report (and black out) the focused password field
  | 'stale-hidden'    // preflight yes, capture refused, but staleGrant stays false
  | 'pixels-stdout';  // the helper puts the image on stdout (base64) — the engine must refuse it

const DIR = '/var/folders/zz/T/elanous-hand/';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const hex = (n: number) => (n.toString(16).padStart(2, '0')).repeat(32);

/** A child process that speaks the helper's line protocol for `frame` / `permissions` (the Swift reply shapes). */
export function scriptedScreenChild(screen: ScreenCase, field: [number, number, number, number], mutation?: MacScreenMutation) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const lines: string[] = [];
  let n = 0;
  function frame(maxEdge: number): Fields {
    const w = maxEdge;
    const h = Math.round(maxEdge * 0.75);
    const ok = (masked: number[][]): Fields => ({
      path: DIR + uuid(++n) + '.png', sha256: hex(n), w, h, masked,
      ...(mutation === 'pixels-stdout' ? { png: 'iVBORw0KGgo' + 'A'.repeat(4096) } : {}),
    });
    switch (screen) {
      case 'stale': return { error: 'permission_screen', staleGrant: mutation !== 'stale-hidden' };
      case 'unjudged': return mutation === 'held-leaks' ? ok([]) : { error: 'frame_held', reason: 'ax_timeout' };
      case 'password': return ok(mutation === 'unmasked' ? [] : [field]);
      default: return ok([]);
    }
  }
  function reply(request: Fields): Fields {
    switch (request.op) {
      case 'frame': return frame(Number(request.maxEdge));
      case 'permissions': return {
        screen: true, control: true, inputMonitoring: false, osPage: 'System & App Protection Override', os: '27.3.0',
        staleGrant: screen === 'stale' && mutation !== 'stale-hidden',
      };
      default: return { error: 'bad_command' };
    }
  }
  stdin.on('data', chunk => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      const request = JSON.parse(line) as Fields;
      const out = JSON.stringify({ ...reply(request), id: request.id });
      lines.push(out);
      setImmediate(() => stdout.write(out + '\n'));
    }
  });
  const child: LineChild = { stdin, stdout, kill: () => {}, on: () => {} };
  return { child, lines };
}

export async function runMacHelperScreenScene(seed: () => number, mutation?: MacScreenMutation): Promise<SimWorldScenarioOutcome> {
  const maxEdge = 320 + Math.floor(seed() * 4) * 160;
  const x = 4 + Math.floor(seed() * 40);
  const y = 30 + Math.floor(seed() * 40);
  const field: [number, number, number, number] = [x, y, 120, 20];
  const checks: [string, unknown, unknown][] = [];
  const same = (label: string, actual: unknown, expected: unknown) => checks.push([label, actual, expected]);

  // C1 · a focused password field → exactly one masked area (ledger shape [x0,y0,x1,y1)), path ⊕ sha256, size ≤ maxEdge.
  {
    const script = scriptedScreenChild('password', field, mutation);
    const got = await lineHelper('macos', script.child).frame!(maxEdge);
    same('password field masked', 'error' in got ? got : got.masked, [{ reason: 'password', rect: [x, y, x + 120, y + 20] }]);
    same('frame names a file, not pixels', 'error' in got ? 'error' : [/\/elanous-hand\/[0-9a-f-]{36}\.png$/.test(got.path), /^[0-9a-f]{64}$/.test(got.sha256), got.width <= maxEdge], [true, true, true]);
    same('zero pixels on stdout', script.lines.every(line => line.length < 1024), true);
  }

  // E1 · the focused field cannot be judged → the frame is held (fail-closed): no path at all.
  {
    const got = await lineHelper('macos', scriptedScreenChild('unjudged', field, mutation).child).frame!(maxEdge);
    same('unjudged focus holds the frame', got, { error: 'frame_held', reason: 'ax_timeout' });
  }

  // E1 · preflight yes, real capture refused → staleGrant in permissions ⊕ permission_screen on frame.
  {
    const helper = lineHelper('macos', scriptedScreenChild('stale', field, mutation).child);
    same('stale grant → staleGrant ⊕ permission error', [await helper.screenPermissions!(), await helper.frame!(maxEdge)], [
      { screen: true, control: true, inputMonitoring: false, staleGrant: true, osPage: 'System & App Protection Override', os: '27.3.0' },
      { error: 'permission_screen', staleGrant: true },
    ]);
  }

  // C1 · normal → path ⊕ sha256, nothing masked.
  {
    const got = await lineHelper('macos', scriptedScreenChild('clear', field, mutation).child).frame!(maxEdge);
    same('normal frame', 'error' in got ? got : [got.masked, got.width, got.height], [[], maxEdge, Math.round(maxEdge * 0.75)]);
  }

  // E1 · contract breaches the engine refuses itself: size past maxEdge, a path outside the helper dir, a masked rect
  // outside the frame — each answers bad_frame_reply (the frame is never trusted).
  {
    const good = { path: DIR + uuid(9) + '.png', sha256: hex(9), w: maxEdge, h: 100, masked: [] };
    same('contract breaches refused', [
      frameReply({ ...good, w: maxEdge + 1 }, maxEdge),
      frameReply({ ...good, path: '/Users/me/Desktop/' + uuid(9) + '.png' }, maxEdge),
      frameReply({ ...good, masked: [[maxEdge - 10, 0, 20, 10]] }, maxEdge),
    ].map(row => 'error' in row ? row.error : 'trusted'), ['bad_frame_reply', 'bad_frame_reply', 'bad_frame_reply']);
  }

  const failed = checks.filter(([, actual, expected]) => !isDeepStrictEqual(actual, expected));
  if (failed.length) {
    const [label, actual, expected] = failed[0];
    return simWorldFailure(`${label}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`, label);
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-NATIVE-MAC-HELPER-SCREEN',
  title: 'macOS hand helper frame: password masked, unjudged focus held, stale grant surfaced, no pixels on stdout',
  async run(ctx) {
    ctx.recorder.event('desktop.mac-hand.screen.scene', { universe: 'test', helper: 'scripted-line-child' });
    return runMacHelperScreenScene(ctx.random);
  },
}];
