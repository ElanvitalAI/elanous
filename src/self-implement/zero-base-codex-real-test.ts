import { readFileSync } from 'node:fs';

const policy = Bun.YAML.parse(readFileSync(new URL('../../policies/zero-base-codex-real-test.yaml', import.meta.url), 'utf8')) as { windowsMachine: string; stages: string[] };
const object = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const nonnegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export interface InstallationTarget {
  releaseId: string;
  mac?: { version: string; sha: string } | undefined;
  windows?: { version: string; sha: string } | undefined;
}

/** Validates claimed evidence; it does not authenticate artifacts or independently observe a run. */
export function validateRealRunReceipt(value: unknown, target?: InstallationTarget): string[] {
  const errors: string[] = [];
  if (!object(value) || value.source !== 'real' || !Array.isArray(value.runs)) return ['real receipt with runs required'];
  for (const os of ['mac', 'windows'] as const) {
    const runs = value.runs.filter((r: unknown) => object(r) && r.os === os);
    if (!runs.length) errors.push(`${os}: missing run`);
    for (const r of runs) {
      const fail = (message: string) => errors.push(`${os}: ${message}`);
      if (!text(r.machine) || (os === 'windows' && r.machine !== policy.windowsMachine)) fail('machine identification required');
      if (!text(r.cleanProvenance)) fail('clean environment provenance required');
      if (!object(r.account) || r.account.purpose !== 'test' || r.account.membership !== 'ordinary') fail('test-only ordinary membership required');
      if (!object(r.installation) || !text(r.installation.version) || typeof r.installation.sha !== 'string' || !/^[a-f0-9]{40}([a-f0-9]{24})?$/i.test(r.installation.sha)) fail('installation version and SHA required');
      else if (target) {
        const artifact = target[os];
        if (r.installation.version !== target.releaseId || r.installation.version !== artifact?.version) {
          fail('installation version does not match the release and desktop artifact');
        }
        if (r.installation.sha !== artifact?.sha) fail('installation SHA does not match the desktop artifact');
      }
      if (!text(r.recording)) fail('recording path required');
      if (!Array.isArray(r.stages) || r.stages.length !== policy.stages.length) fail('all ordered stages required');
      else for (const [i, name] of policy.stages.entries()) {
        const s: unknown = r.stages[i];
        if (!object(s) || s.name !== name || s.completed !== true || !nonnegative(s.minutes) || !Number.isInteger(s.clicks) || s.clicks < 0 || !Array.isArray(s.commands) || !s.commands.length || !s.commands.every((c: unknown) => object(c) && text(c.command) && c.exitCode === 0)) fail(`stage ${name} incomplete`);
      }
      if (!Array.isArray(r.defects) || !r.defects.every((d: unknown) => object(d) && text(d.id) && text(d.link) && typeof d.blocking === 'boolean' && typeof d.resolved === 'boolean' && (!d.blocking || d.resolved))) fail('linked defects and zero unresolved blockers required');
    }
  }
  if (value.runs.some((r: unknown) => !object(r) || (r.os !== 'mac' && r.os !== 'windows'))) errors.push('unknown run');
  return errors;
}
