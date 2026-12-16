import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyDoctorFixes } from '../../../cli/doctor-fix.js';
import { applyOnboardingFixes, liveAdminRunner } from '../../../cli/doctor-onboarding.js';
import { isPs1EncodingSafe, writePs1File } from '../../../platform/win-ps1-write.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-PS1-ENCODING-GUARD',
  title: 'Windows PowerShell 5.1 reads the elevated script with a Korean TEMP path',
  async run(ctx) {
    const home = mkdtempSync(join(tmpdir(), '홍길동-'));
    try {
      const file = join(home, 'Documents', 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1');
      const env = {
        ...process.env, HOME: home, USERPROFILE: home, TEMP: home,
        SSH_CONNECTION: '', SSH_CLIENT: '', ELANOUS_NO_GUIDE_PAGE: '1',
        ELANOUS_POWERSHELL_PROFILE: file, SystemRoot: 'C:\\Windows', PSModulePath: 'C:\\PowerShell\\7\\Modules',
      };
      let elevations = 0;
      const admin = liveAdminRunner(env, 'unused', {
        platform: 'win32', tmpdir: () => env.TEMP,
        spawnSync(command, args, options) {
          if (command === 'reg') {
            assert.equal(args[0], 'query');
            return { status: 1 };
          }
          assert.equal(command, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
          assert.equal(options.env?.PSModulePath, undefined);
          const launch = args.join(' ');
          assert.ok(launch.includes("Start-Process 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' -Verb RunAs"));
          const script = /'-File','((?:''|[^'])+)'/.exec(launch)?.[1]?.replaceAll("''", "'");
          assert.ok(script);
          assert.equal(dirname(dirname(script)), env.TEMP);
          assert.equal(script, join(dirname(script), 'elevated.ps1'));
          const bytes = readFileSync(script);
          const result = join(dirname(script), 'result.txt');
          assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf');
          assert.ok(bytes.includes(Buffer.from("Set-Content -LiteralPath '" + result.replaceAll("'", "''") + "'")));
          assert.ok(bytes.includes(Buffer.from('cmd /d /s /c "echo 수리"')));
          assert.equal(isPs1EncodingSafe(bytes.subarray(3)), false);
          elevations++;
          // ps1-encoding: not-ps1 simulated administrator result code in result.txt
          writeFileSync(result, '0');
          ctx.recorder.event('doctor.elevated.ps1', { bom: bytes.subarray(0, 3).toString('hex'), temp: env.TEMP });
          return { status: 0 };
        },
      });
      const batch = applyOnboardingFixes({
        platform: 'win32', side: 'native', tools: [], todo: 1,
        env: [{ id: 'repair', status: 'fixable', value: '', admin: true, fix: 'echo 수리' }],
      }, () => assert.fail('expected elevation'), { runAdmin: admin.runner });
      assert.equal(elevations, 1);
      assert.equal(batch.approval, 'approved');
      assert.equal(batch.ran[0]?.code, 0);

      // No injected file operations. Exercise both exclusive creation and native append.
      const repair = () => {
        const item = applyDoctorFixes({
          env, home, cacheDir: home, keyNames: [],
          readiness: { platform: 'win32', installPrefix: 'C:\\Users\\홍길동\\elanous', pathEntries: [] },
        }, true, new Set(['install-path'])).items.find(i => i.id === 'install-path');
        assert.equal(item?.result, 'fixed', `install-path ${item?.result}: ${item?.reason ?? 'missing item'}`);
      };
      repair();
      const profile = readFileSync(file);
      assert.equal(profile.subarray(0, 3).toString('hex'), 'efbbbf');
      assert.ok(profile.includes(Buffer.from("$env:PATH = 'C:\\Users\\홍길동\\elanous\\bin'")));
      writePs1File(file, '# 기존 설정\r\n');
      repair();
      const original = Buffer.from('\uFEFF# 기존 설정\r\n');
      assert.deepEqual(readFileSync(file + '.elanous-doctor.bak'), original);
      assert.deepEqual(readFileSync(file), Buffer.concat([original, profile.subarray(3)]));
      return { ok: true };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
