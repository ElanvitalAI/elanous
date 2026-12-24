import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

type State = 'old' | 'cargo' | 'conflict' | 'gnu' | 'good' | 'unknown';
const bin = 'C:\\Users\\student\\.cargo\\bin';
const target = 'stable-x86_64-pc-windows-msvc';
const expected: Record<'en' | 'ko', Record<State, string>> = {
  en: {
    old: `Rust 1.0.0 is below the minimum 1.100.1 · rustup update ${target}`,
    cargo: `cargo cannot run · rustup update ${target}`,
    conflict: `cargo or rustc from another installation resolves first: C:\\other\\cargo.exe · $env:Path = "${bin};$env:Path"`,
    gnu: `The default Rust toolchain is GNU · rustup default ${target}`,
    good: 'Rust stable 9.0.0', unknown: 'Rust not measured',
  },
  ko: {
    old: `Rust 1.0.0은 최소 1.100.1보다 낮습니다 · rustup update ${target}`,
    cargo: `cargo를 실행할 수 없습니다 · rustup update ${target}`,
    conflict: `다른 설치의 cargo 또는 rustc가 먼저 잡힙니다: C:\\other\\cargo.exe · $env:Path = "${bin};$env:Path"`,
    gnu: `기본 Rust 툴체인이 GNU입니다 · rustup default ${target}`,
    good: 'Rust stable 9.0.0', unknown: 'Rust 측정하지 못함',
  },
};

// Scripted Windows command responses; only read-only commands are accepted.
function madeUpProbe(state: State, lang: 'ko' | 'en', calls: string[]): OnboardingDeps {
  const ok = (stdout: string) => ({ code: 0, stdout });
  return { platform: 'win32', home: 'C:\\Users\\student', env: { USERPROFILE: 'C:\\Users\\student', PROCESSOR_ARCHITECTURE: 'AMD64', LANG: lang },
    exists: p => [bin + '\\rustup.exe', bin + '\\cargo.exe', bin + '\\rustc.exe'].includes(p),
    run(cmd, args) {
      calls.push(`${cmd} ${args.join(' ')}`);
      if (cmd === bin + '\\rustup.exe' && args.join(' ') === 'toolchain list') return ok(target);
      if (cmd === bin + '\\rustup.exe' && args.join(' ') === 'default') return ok(state === 'gnu' ? 'stable-x86_64-pc-windows-gnu (default)' : `${target} (default)`);
      if (cmd === bin + '\\rustup.exe' && args.join(' ') === `run ${target} rustc -V`) return ok(`rustc ${state === 'old' ? '1.0.0' : '9.0.0'}`);
      if (cmd === bin + '\\cargo.exe' && args.join(' ') === `+${target} -V`) return state === 'unknown' ? null : state === 'cargo' ? { code: 1, stdout: '' } : ok('cargo 9.0.0');
      if (cmd === 'where.exe' && ['cargo', 'rustc'].includes(args[0]!)) return ok(state === 'conflict' && args[0] === 'cargo' ? 'C:\\other\\cargo.exe\r\n' + bin + '\\cargo.exe' : bin + '\\' + args[0] + '.exe');
      if (cmd === 'pwsh.exe' && args.at(-1)?.includes("GetEnvironmentVariable('Path','User')")) return ok(bin);
      if (cmd === bin + '\\rustc.exe' && args.at(-1) === '-vV') return ok(`host: ${state === 'gnu' && args.length === 1 ? 'x86_64-pc-windows-gnu' : 'x86_64-pc-windows-msvc'}`);
      if (cmd === bin + '\\rustup.exe' && args[0] === 'show') return ok('active toolchain\nname: stable-x86_64-pc-windows-gnu\nactive because: default');
      if (cmd.endsWith('vswhere.exe')) return ok('C:\\VS');
      throw new Error(`unexpected probe ${cmd} ${args.join(' ')}`);
    } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOCTOR-RUST-STATES', title: 'Doctor names unusable Rust without repairing it',
  async run(ctx) {
    for (const lang of ['en', 'ko'] as const) for (const state of ['old', 'cargo', 'conflict', 'gnu', 'good', 'unknown'] as const) {
      for (const mode of ['text', 'json', 'fix'] as const) {
        const json = mode !== 'text';
        const calls: string[] = [], lines: string[] = [];
        const probe = madeUpProbe(state, lang, calls);
        const program = new Command().exitOverride();
        registerDoctorCommand(program, { platform: 'win32', onboardingDeps: probe, home: probe.home,
          exists: () => false, readdir: () => [], readiness: { platform: 'win32' },
          localLlmInventory: async () => ({ nodes: [], models: [], at: 0, cached: false, warnings: [] }),
          probeSubscriptionBrains: async () => [],
          probeNodeLts: async () => ({ installed: null, latestLts: null, minimumMajor: 0, outdated: false, install: null }),
          out: { log: line => lines.push(line) }, setExitCode: () => {} });
        await program.parseAsync(['doctor', ...(json ? ['--json'] : []), ...(mode === 'fix' ? ['--fix'] : [])], { from: 'user' });
        const output = lines.join('\n');
        if (mode === 'fix') {
          const plan = JSON.stringify(JSON.parse(output).plan);
          assert.doesNotMatch(plan, /rust|build.?tools|visual studio/i, `${lang}/${state}: expected no Rust fix, observed ${plan}`);
          assert.equal(calls.length, 0, `${lang}/${state}: expected no Rust probe during --fix, observed ${JSON.stringify(calls)}`);
          continue;
        }
        const actual = json ? JSON.parse(output).rust.summary : output.split('\n').at(-1);
        assert.equal(actual, expected[lang][state], `${lang}/${state}/${json ? 'json' : 'text'}: expected ${JSON.stringify(expected[lang][state])}, observed ${JSON.stringify(actual)}`);
        if (json) assert.equal(JSON.parse(output).rust.fix, undefined, `${state}: expected no repair action, observed ${JSON.stringify(JSON.parse(output).rust.fix)}`);
        assert.ok(calls.some(c => c.includes('toolchain list')), `${state}: expected real doctor probe, observed ${JSON.stringify(calls)}`);
        ctx.recorder.event('doctor.rust.state', { lang, state, json, summary: actual });
      }
    }
    return { ok: true };
  },
}];
