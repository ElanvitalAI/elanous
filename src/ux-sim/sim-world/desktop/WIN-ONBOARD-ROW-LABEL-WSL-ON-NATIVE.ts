// WIN-ONBOARD-ROW-LABEL-WSL-ON-NATIVE — native onboarding names its own rows.
// WSL and Ubuntu appear only when that mode is added. A finished doctor has no leftover partial line.
import assert from 'node:assert/strict';
import windowsPolicy from '../../../../graphs/policies/desktop-win-add-wsl.yaml';
import { kitCheckRowIds, readKitCheck } from '../../../../apps/desktop/src/first-run-win.js';
import type { SimWorldScenario } from '../types.js';

const CHECK = {
  complete: true,
  checkedAt: '2026-12-18T13:40:00+09:00',
  rows: {
    WSL: ['OK', 'WSL 2 is installed'],
    Ubuntu: ['OK', 'Ubuntu-24.04'],
    PowerShell: ['OK', 'pwsh 7'],
    Elanous: ['OK', 'ready'],
  },
  blocked: [],
};

function partial(locale: 'en' | 'ko', rows: string): string {
  return windowsPolicy.windows.add_wsl[locale].partial.replace('{rows}', rows);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-ONBOARD-ROW-LABEL-WSL-ON-NATIVE',
    title: 'Native onboarding rows come from the mode, and a finished doctor has no partial line',
    async run() {
      assert.deepEqual(kitCheckRowIds('native'), ['PowerShell', 'Elanous']);
      assert.deepEqual(kitCheckRowIds('wsl'), ['WSL', 'Ubuntu', 'PowerShell', 'Elanous']);
      assert.deepEqual(kitCheckRowIds(), ['WSL', 'Ubuntu', 'PowerShell', 'Elanous']);

      const bytes = Buffer.from(JSON.stringify(CHECK));
      const native = readKitCheck(bytes, 'native');
      const wsl = readKitCheck(bytes, 'wsl');
      assert.deepEqual(native?.rows.map(row => row.id), ['PowerShell', 'Elanous']);
      assert.equal(native?.rows.some(row => row.id === 'WSL' || row.id === 'Ubuntu'), false);
      assert.deepEqual(wsl?.rows.map(row => row.id), ['WSL', 'Ubuntu', 'PowerShell', 'Elanous']);
      assert.equal(native?.rows.every(row => row.status === 'OK'), true);

      for (const locale of ['en', 'ko'] as const) {
        const done = partial(locale, '');
        assert.equal(done.includes('부분 완료'), false);
        assert.equal(done.includes('partially complete'), false);
        const failed = partial(locale, 'bun');
        assert.match(failed, /bun/);
        assert.match(failed, /eln doctor --fix --yes/);
        assert.equal(failed.includes('부분 완료'), false);
      }
      return { ok: true };
    },
  },
];
