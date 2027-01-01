import { compareObservedScreens, type ScreenObservation } from '../../../rtcu/multi-os/compare-screens.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const mac: ScreenObservation = {
  image: 'mac-settings.png',
  content: { x: 10, y: 30, width: 200, height: 100 },
  elements: [
    { id: 'save', text: 'Save', box: { x: 110, y: 80, width: 60, height: 20 }, clipped: false },
    { id: 'word', text: 'Open account settings', box: { x: 30, y: 40, width: 100, height: 10 }, clipped: false },
  ],
};

const configuredThreshold = 0.2; // 출처: 내부 문서 `SIMKIT`

const windows: ScreenObservation = {
  image: 'windows-settings.png',
  content: { x: 5, y: 20, width: 200, height: 100 },
  elements: [
    { id: 'save', text: 'Save', box: { x: 105, y: 70, width: 60, height: 20 }, clipped: true },
    { id: 'word', text: 'Open settings', box: { x: 25, y: 30, width: 100, height: 10 }, clipped: false },
  ],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-SAME-APP-COMPARED',
  title: 'Name differences between the same app on Windows and Mac',
  async run(ctx) {
    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('winmac.compare.check', { label, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
      }
    };

    const result = await compareObservedScreens({
      windows: () => windows,
      mac: () => mac,
      sizeThreshold: configuredThreshold,
    });
    check('C1 exact missing word and clipped button', result.differences.map(difference => [difference.kind, difference.description]), [
      ['clipped', 'Save is clipped on Windows.'],
      ['missing', 'account is missing on Windows.'],
    ]);
    check('C1 marks at both locations', [
      result.windows.marks.map(mark => [mark.number, mark.box.x, mark.box.y, mark.estimated]),
      result.mac.marks.map(mark => [mark.number, mark.box.x, mark.box.y, mark.estimated]),
    ], [
      [[1, 105, 70, false], [2, 25, 30, false]],
      [[1, 110, 80, false], [2, 30, 40, false]],
    ]);
    check('C1 keeps both content images for display', [result.windows.image, result.mac.image], [
      'windows-settings.png', 'mac-settings.png',
    ]);

    const sameContentDifferentChrome: ScreenObservation = {
      image: 'windows-with-frame.png',
      content: { x: 0, y: 0, width: 400, height: 200 },
      elements: [
        { id: 'save', text: 'Save', box: { x: 200, y: 100, width: 120, height: 40 }, clipped: false },
        { id: 'word', text: 'Open account settings', box: { x: 40, y: 20, width: 200, height: 20 }, clipped: false },
      ],
    };
    check('E1 different content sizes preserve relative element sizes', (await compareObservedScreens({
      windows: () => sameContentDifferentChrome,
      mac: () => mac,
      sizeThreshold: configuredThreshold,
    })).differences, []);
    check('C2 frame and smoothing ignored', (await compareObservedScreens({
      windows: () => sameContentDifferentChrome,
      mac: () => mac,
      sizeThreshold: configuredThreshold,
    })).differences, []);

    const unavailable = await compareObservedScreens({
      windows: () => ({ ...windows, elements: null }),
      mac: () => mac,
      sizeThreshold: configuredThreshold,
    });
    check('unavailable measurements are not observed', unavailable.notObserved, ['Windows text and controls not observed']);
    check('unavailable measurements do not invent differences', unavailable.differences, []);

    const largerButton = await compareObservedScreens({
      windows: () => ({ ...windows, elements: windows.elements!.map(element => element.id === 'save'
        ? { ...element, clipped: false, box: { ...element.box, width: 80 } }
        : element.id === 'word' ? { ...element, text: 'Open account settings' } : element) }),
      mac: () => mac,
      sizeThreshold: configuredThreshold,
    });
    check('configured size threshold', largerButton.differences.map(difference => difference.kind), ['size']);

    const korean = await compareObservedScreens({
      windows: () => ({ ...windows, elements: [
        { id: 'settings', text: '설정', box: { x: 25, y: 30, width: 100, height: 10 }, clipped: true },
      ] }),
      mac: () => ({ ...mac, elements: [
        { id: 'settings', text: '설정', box: { x: 30, y: 40, width: 100, height: 10 }, clipped: false },
      ] }),
      sizeThreshold: configuredThreshold,
    });
    check('U1 Korean settings label clipped on Windows', korean.differences.map(d => [d.kind, d.description]), [
      ['clipped', '설정 is clipped on Windows.'],
    ]);
    check('U1 marks on both systems', [korean.windows.marks.length, korean.mac.marks.length], [1, 1]);

    return failures.length ? simWorldFailure(failures.join('\n'), 'comparison scene check failed') : { ok: true };
  },
}];
