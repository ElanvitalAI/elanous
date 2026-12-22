import { expect, test } from 'bun:test';
import { nativeFrameCommand } from './computer-use-coordinates.js';
import type { NativeInputCommand } from './computer-use-host-native.js';
import type { ScreenFrame } from '../../../apps/desktop/src/computer-use-ledger.js';

const frame: ScreenFrame = { app: 'FixtureApp', width: 200, height: 100, pixels: new Uint8Array(0), regions: [],
  inputGeometry: { scale: 2, origin: [-100, 50] } };
const command = (line: string, extra: Partial<NativeInputCommand> = {}): NativeInputCommand =>
  ({ cmdId: 'c', line, verb: line.split(' ')[0]!, mode: 'drive', targetApp: frame.app, ...extra });

test('explicit target and redundant line map once without mutating reviewed input', () => {
  const input = command('click 40 20', { target: { x: 40, y: 20, display: 1 } });
  expect(nativeFrameCommand(input, frame)).toEqual({ ...input, line: 'click -80 60', target: { x: -80, y: 60, display: 1 } });
  expect(input.target).toEqual({ x: 40, y: 20, display: 1 });
  expect(input.line).toBe('click 40 20');
});

test('AX references and scroll deltas stay unchanged; explicit drag destination maps', () => {
  const element = { table: 't1', n: 1 };
  const ax = command('click #1', { element });
  expect(nativeFrameCommand(ax, frame)).toEqual(ax);
  const scroll = command('scroll -3', { target: { x: 40, y: 20 } });
  expect(nativeFrameCommand(scroll, frame)).toEqual({ ...scroll, target: { x: -80, y: 60 } });
  const drag = command('drag 100 80', { element });
  expect(nativeFrameCommand(drag, frame)).toEqual({ ...drag, line: 'drag -50 90' });
  const key = command('press 2');
  expect(nativeFrameCommand(key, frame)).toEqual(key);
});

test('legacy native coordinates and effective capture scales retain their contract', () => {
  const input = command('click 40 20');
  expect(nativeFrameCommand(input)).toBe(input);
  expect(nativeFrameCommand(input, { ...frame, inputGeometry: undefined })).toBe(input);
  expect(nativeFrameCommand(input, { ...frame, inputGeometry: { scale: 1, origin: [0, 0] } })).toEqual(input);
  expect(nativeFrameCommand(input, { ...frame, inputGeometry: { scale: 0.5, origin: [10, 20] } })).toEqual({ ...input, line: 'click 90 60' });
});

test('invalid geometry and off-frame endpoints fail before native delivery', () => {
  for (const scale of [0, -1, NaN, Infinity]) {
    expect(nativeFrameCommand(command('click 1 1'), { ...frame, inputGeometry: { scale, origin: [0, 0] } }))
      .toBe('invalid capture geometry');
  }
  for (const line of ['click -1 0', 'click 200 0', 'click 0 100', 'drag 0 0 200 0']) {
    expect(nativeFrameCommand(command(line), frame)).toBe('point outside captured frame');
  }
  expect(nativeFrameCommand(command('click Save'), frame)).toBe('missing frame coordinates');
});
