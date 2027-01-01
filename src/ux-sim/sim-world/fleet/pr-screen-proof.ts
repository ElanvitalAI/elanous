// PR-SCREEN-PROOF — a pull request that changes a screen carries a picture of the changed
// screen. The picture is taken from the commit of the pull request (a stale picture from
// another commit is refused), and a picture with a login, a key or a person's data is not
// attached. The real worker code (src/worker/pr-screen-proof.ts) is driven here against fake
// capture devices whose pictures live in ctx.universeRoot.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  isScreenChange,
  screenProofForPr,
  screenProofMarkdown,
  type CaptureDevice,
  type ScreenPr,
} from '../../../worker/pr-screen-proof.js';
import type { SimWorldScenario } from '../types.js';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), D = 'd'.repeat(40);
const F = 'f'.repeat(40), G = 'g'.repeat(40), K = 'k'.repeat(40), P = 'p'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-SCREEN-PROOF',
  title: 'Rules for the picture of a changed screen: from the pull request\'s own commit, without a login, a key or a person',
  async run(ctx) {
    // Fake capture devices: one picture file per commit in the universe, with what the
    // capture classifier saw in it. The stale device answers a commit it has no picture for
    // with the newest picture it does have — the code under test must refuse that answer.
    const root = `${ctx.universeRoot}/capture`;
    const staleRoot = `${ctx.universeRoot}/capture-stale`;
    const emptyRoot = `${ctx.universeRoot}/capture-empty`;
    for (const dir of [root, staleRoot, emptyRoot]) mkdirSync(dir, { recursive: true });
    const put = (dir: string, commit: string, png: string, tags: string[]) => {
      writeFileSync(`${dir}/${commit}.png`, png);
      writeFileSync(`${dir}/${commit}.tags.json`, JSON.stringify({ tags }));
    };
    put(root, A, 'PNG-home-screen', []);
    put(root, C, 'PNG-login-screen', ['login']);
    put(root, K, 'PNG-keys-screen', ['key', 'token']);
    put(root, P, 'PNG-personal-screen', ['person']);
    put(staleRoot, D, 'PNG-older-screen', []);
    // F has no picture anywhere: its device cannot capture.

    const load = (dir: string, commit: string) => {
      try {
        const png = readFileSync(`${dir}/${commit}.png`, 'utf8');
        const tags = JSON.parse(readFileSync(`${dir}/${commit}.tags.json`, 'utf8')).tags as string[];
        return { fromCommit: commit, bytes: Buffer.byteLength(png, 'utf8'), tags };
      } catch { return null; }
    };
    const asked: string[] = [];
    const exact: CaptureDevice = { captureAtCommit(commit) { asked.push(`exact ${commit}`); return load(root, commit); } };
    const stale: CaptureDevice = { captureAtCommit(commit) { asked.push(`stale ${commit}`); return load(staleRoot, commit) ?? load(staleRoot, D); } };
    const empty: CaptureDevice = { captureAtCommit(commit) { asked.push(`empty ${commit}`); return load(emptyRoot, commit); } };

    const prs: readonly [ScreenPr, CaptureDevice][] = [
      [{ number: 101, head: A, files: ['apps/desktop/src/views/Home.tsx', 'src/kit/deco.ts'] }, exact],
      [{ number: 102, head: B, files: ['src/kit/text.ts', 'README.md'] }, exact],
      [{ number: 103, head: C, files: ['src/ui/panes/Settings.svelte'] }, exact],
      [{ number: 104, head: G, files: ['apps/web/src/screens/Map.vue'] }, stale],
      [{ number: 105, head: K, files: ['plugins/studio/views/Canvas.vue'] }, exact],
      [{ number: 106, head: P, files: ['apps/desktop/src/components/Chart.tsx'] }, exact],
      [{ number: 107, head: F, files: ['apps/desktop/src/views/Chat.jsx'] }, empty],
    ];
    const out = prs.map(([pr, device]) => {
      const proof = screenProofForPr(pr, device);
      ctx.recorder.event('screen-proof', { pr: proof.pr, attached: proof.attached !== null, reason: proof.reason });
      return proof;
    });

    // C0 which pull requests are screen changes at all.
    assert.deepEqual(prs.map(([pr]) => isScreenChange(pr.files)), [true, false, true, true, true, true, true]);
    // C1 the changed screen is proved with a picture taken from the pull request's own commit.
    assert.deepEqual(out[0]!.attached, { fromCommit: A, bytes: 15, tags: [] });
    assert.deepEqual([out[0]!.reason, out[0]!.screen, out[0]!.askedAt], ['attached', 'apps/desktop/src/views/Home.tsx', [A]]);
    assert.equal(screenProofMarkdown(out[0]!)!.includes('aaaaaaaaaaaa'), true);
    // C2 a pull request with no screen change carries no picture, and its device is never asked.
    assert.deepEqual([out[1]!.attached, out[1]!.reason, out[1]!.askedAt, screenProofMarkdown(out[1]!)], [null, 'no-screen-change', [], null]);
    // C3 a picture with a login, a key or a person's data is not attached.
    assert.deepEqual(
      [[out[2]!.attached, out[2]!.reason], [out[4]!.attached, out[4]!.reason], [out[5]!.attached, out[5]!.reason]],
      [[null, 'sensitive:login'], [null, 'sensitive:key,token'], [null, 'sensitive:person']],
    );
    // C4 the picture must come from the commit of the pull request: a stale picture is refused.
    assert.deepEqual([out[3]!.attached, out[3]!.reason, out[3]!.askedAt], [null, 'picture-not-from-pr-commit', [G]]);
    // C5 the device could not capture: no picture, and the reason says so.
    assert.deepEqual([out[6]!.attached, out[6]!.reason, out[6]!.askedAt], [null, 'capture-unavailable', [F]]);
    // Every ask went to the pull request's own commit, in order, and nothing else was asked.
    assert.deepEqual(asked, [`exact ${A}`, `exact ${C}`, `stale ${G}`, `exact ${K}`, `exact ${P}`, `empty ${F}`]);
    // A refused proof produces no markdown for the pull request body.
    assert.equal(screenProofMarkdown(out[2]!), null);
    ctx.recorder.event('screen-proof', { attached: out.filter(p => p.attached !== null).length, refused: out.filter(p => p.attached === null).length });
    return { ok: true };
  },
}];
