import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** The CEO's order of 2026-12-29 put «캡처» in the place of the question «이 화면을 채팅에 첨부할까요?»: a picture taken with the buttons of the iPhone opens the same screen. */
function checkScreenshotFlow(pictureSrc: string, rootSrc: string, captureSrc: string): string[] {
  const mismatches: string[] = [];

  // C1: a picture taken with the buttons of the iPhone still leads to a way into the chat.
  if (!/UIApplication\.userDidTakeScreenshotNotification\)\)\s*\{ _ in capture\(\) \}/.test(rootSrc)) mismatches.push('C1: WorkRoot does not open the capture when the iPhone takes a picture');
  if (!/private func capture\(/.test(rootSrc) || !rootSrc.includes('WorkPicture.take(') || !rootSrc.includes('WorkCapture.open(')) mismatches.push('C1: WorkRoot.capture() does not hand the picture of the window to the capture screen');
  if (!captureSrc.includes('"채팅으로 보내기"') || !captureSrc.includes('sender.send(parcel, from: outbox)')) mismatches.push('C1: the capture screen does not send into a chat');

  // E1: a failed send says so and keeps the picture in sight; the person can leave; secrets are painted over; nothing stays on the disk.
  if (!captureSrc.includes('보내지 못했어요.') || !captureSrc.includes('"다시 보내기"')) mismatches.push('E1: a failed send says nothing, or cannot be sent again');
  if (!captureSrc.includes('small("닫기")')) mismatches.push('E1: the capture screen cannot be closed');
  if (!pictureSrc.includes('elanousSecrets()') || !pictureSrc.includes('drawing.fill(')) mismatches.push('E1: fields for passwords and codes are not painted over');
  if (!captureSrc.includes('outbox.remove(id)')) mismatches.push('E1: the picture stays on the phone after a send');
  // What the app knows about itself goes to the person's computer only, never with «공유».
  if (!captureSrc.includes('activityItems: model.pictures,')) mismatches.push('E1: «공유» hands out more than the pictures');
  if (!/var pictures: \[UIImage\]/.test(captureSrc)) mismatches.push('E1: what «공유» hands out is not only pictures');

  return mismatches;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-62297-PROOF',
    title: 'A picture taken on the iPhone finds its way into the chat (#62297)',
    async run(ctx) {
      const workPicturePath = join(REPO_ROOT, 'apps/ios/ElanousiOS/ElanousiOS/Work/WorkPicture.swift');
      const workRootPath = join(REPO_ROOT, 'apps/ios/ElanousiOS/ElanousiOS/Work/WorkRoot.swift');
      const workCapturePath = join(REPO_ROOT, 'apps/ios/ElanousiOS/ElanousiOS/Work/WorkCapture.swift');

      const workPictureSrc = readFileSync(workPicturePath, 'utf8');
      const workRootSrc = readFileSync(workRootPath, 'utf8');
      const workCaptureSrc = readFileSync(workCapturePath, 'utf8');

      // U1: Synthetic reproduction of the #62297 failure (WorkPictureFailed-only without WorkPictureOffer) must fail check.
      const syntheticBrokenPicture = `struct WorkPictureFailed: ViewModifier { @Binding var failed: Bool; func body(content: Content) -> some View { content } }`;
      const syntheticBrokenRoot = `.modifier(WorkPictureFailed(failed: $notAttached))`;
      const u1Mismatches = checkScreenshotFlow(syntheticBrokenPicture, syntheticBrokenRoot, '');
      ctx.recorder.event('land.post-land-core.62297', {
        seed: ctx.seed,
        case: 'U1-synthetic-broken',
        detectedCount: u1Mismatches.length,
      });
      if (u1Mismatches.length === 0) {
        return { ok: false, diff: 'U1: synthetic #62297 broken input was not detected as a failure' };
      }

      // C1 & E1: Current product code on disk must satisfy all checks.
      const mismatches = checkScreenshotFlow(workPictureSrc, workRootSrc, workCaptureSrc);
      ctx.recorder.event('land.post-land-core.62297', {
        seed: ctx.seed,
        case: 'C1-E1-product',
        mismatchCount: mismatches.length,
      });

      if (mismatches.length > 0) {
        return { ok: false, reason: 'post-land #62297 contract differs', diff: mismatches.join('\n') };
      }
      return { ok: true };
    },
  },
];
