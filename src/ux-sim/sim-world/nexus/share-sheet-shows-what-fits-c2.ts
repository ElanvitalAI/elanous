// The Swift package links the same SharePlaces source as the app and extension.
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHARE-SHEET-SHOWS-WHAT-FITS-C2',
  title: 'Share actions survive slow responses and absent fields',
  async run(ctx) {
    const command = Bun.spawn(['swift', 'test', '--filter', 'SharePlacesTests'], {
      cwd: join(process.cwd(), 'apps/ios/ElanousiOSKitTests'), stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(command.stdout).text(), new Response(command.stderr).text(), command.exited,
    ]);
    if (code !== 0) return simWorldFailure('expected SharePlacesTests to pass', `swift test exited ${code}: ${stderr}`);
    for (const name of ['testActionDecodingFilteringAndCache', 'testResponseWithoutActionsPreservesBuild11Behavior', 'testTheNamesOfAnotherComputerAreNotShown', 'testTheSheetSaysWhatWillHappenAndOffersWordsThatFit']) {
      if (!stdout.includes(name)) return simWorldFailure(`expected ${name} to run`, 'test name absent from swift test output');
    }
    ctx.recorder.event('share-places-swift-tests', { passed: true });
    return { ok: true };
  },
}];
