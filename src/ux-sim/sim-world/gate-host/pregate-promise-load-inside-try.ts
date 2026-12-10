import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const tools = join(ctx.universeRoot, 'RES', 'tools');
  mkdirSync(tools, { recursive: true });
  const script = join(tools, 'pregate.py');
  copyFileSync('seat-state/RES/tools/pregate.py', script);
  const python = `import importlib.util,json,sys
from pathlib import Path
spec=importlib.util.spec_from_file_location('pregate',sys.argv[1])
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
r=m.promise_check(1,'synthetic')
assert r == {'status':'UNMEASURED','pr':1,'head':'synthetic','warnings':[{'kind':'promise-check-unmeasured','item':'FileNotFoundError'}]}, r
print('MISSING_MODULE_UNMEASURED')
checker=Path(sys.argv[1]).with_name('promise-check.py')
checker.write_text('raise ImportError("synthetic import failure")\\n')
r=m.promise_check(1,'synthetic')
assert r == {'status':'UNMEASURED','pr':1,'head':'synthetic','warnings':[{'kind':'promise-check-unmeasured','item':'ImportError'}]}, r
checker.unlink()
print('IMPORT_ERROR_UNMEASURED')`;
  try {
    const output = execFileSync('python3', ['-c', python, script], { encoding: 'utf8' });
    if (!output.includes('PROMISE_CHECK UNMEASURED warnings=1') || !output.includes('MISSING_MODULE_UNMEASURED')) {
      return { ok: false, reason: 'missing module warning mismatch', diff: output };
    }
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
    const head = git('rev-parse', 'HEAD');
    const base = git('rev-parse', 'HEAD^');
    const plan = execFileSync('python3', [script, head, '--base', base, '--plan'], {
      encoding: 'utf8', env: { ...process.env, HOME: ctx.universeRoot, RES_ADMITTED_HOSTS: '', RES_HOST_LEDGER: join(ctx.universeRoot, 'missing-ledger') },
    });
    const parsed = JSON.parse(plan) as { status?: string; head?: string; base?: string; security?: string };
    if (parsed.status !== 'PLAN_ONLY_NOT_EXECUTED' || parsed.head !== head || parsed.base !== base || parsed.security !== 'REVIEW_REQUIRED') {
      return { ok: false, reason: 'plan preservation mismatch', diff: plan };
    }
    ctx.recorder.event('pregate.promise_check', { status: 'UNMEASURED', reason: 'FileNotFoundError', next: 'continue', plan: parsed.status });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: 'pregate invocation failed', diff: String(error) };
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'PREGATE-PROMISE-LOAD-INSIDE-TRY', title: 'Missing promise checker is warning-only', run },
];
