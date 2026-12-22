import { expect, test } from 'bun:test';
import { windowsTextBackend } from '../../../../apps/desktop/src/windows-text-input.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { binding, command, fixture, simWorldScenarios } from './win-korean-ime-input.js';
const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === scene.id)).toBe(true);
  expect(await scene.run(ctx)).toEqual({ ok: true });
});
test('UIA first preserves selection semantics and never toggles IME', async () => {
  const f = fixture(true);
  f.port.inspect = async () => ({ token: 'fixture', value: 'before old after', start: 7, end: 10, imeOpen: true });
  expect((await windowsTextBackend(f.port, () => {}).apply(command('새'), new AbortController().signal, binding)).applied).toBe(true);
  expect(f.value()).toBe('before 새 after');
  expect(f.calls).toEqual(['uia', 'verify']);
});
test('mismatch and restore failure cannot report success', async () => {
  for (const failure of ['mismatch', 'restore']) {
    const f = fixture();
    if (failure === 'mismatch') f.port.readValue = async () => 'wrong';
    else {
      const set = f.port.setIme;
      f.port.setIme = async (field, open) => { if (open) throw new Error('fixture'); await set(field, open); };
    }
    const result = await windowsTextBackend(f.port, () => {}).apply(command('한글'), new AbortController().signal, binding);
    expect(result.applied).toBe(false);
    expect(result.started).toBe(true);
  }
});
test('stop between IME close and delivery restores IME without typing', async () => {
  const f = fixture(); const controller = new AbortController(); const set = f.port.setIme;
  f.port.setIme = async (field, open) => { await set(field, open); if (!open) controller.abort(); };
  const result = await windowsTextBackend(f.port, () => {}).apply(command('한글'), controller.signal, binding);
  expect(result.applied).toBe(false);
  expect(f.calls).toEqual(['uia', 'ime:false', 'ime:true']);
  expect(f.ime()).toBe(true);
});
test('unknown API write outcome is never retried as Unicode', async () => {
  const f = fixture();
  f.port.setValue = async () => { throw new Error('fixture'); };
  const result = await windowsTextBackend(f.port, () => {}).apply(command('한글'), new AbortController().signal, binding);
  expect(result.started).toBe(true);
  expect(result.applied).toBe(false);
  expect(f.calls).toEqual([]);
});
