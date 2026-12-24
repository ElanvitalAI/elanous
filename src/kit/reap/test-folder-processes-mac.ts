import { spawnSync } from 'node:child_process';

export function readMacProcesses(asRoot: boolean, run = spawnSync): { status: number | null; stdout: string } {
  const read = (cmd: string, args: string[]) => run(asRoot ? 'sudo' : cmd, asRoot ? ['-n', cmd, ...args] : args,
    { encoding: 'utf8', timeout: 60_000, maxBuffer: 256 * 2 ** 20 });
  if (!asRoot) return { status: 1, stdout: '' };
  const ps = read('ps', ['eww', '-axo', 'pid=,command=']);
  const files = read('lsof', ['-nP', '-Fpn']);
  if (ps.status !== 0 || files.status !== 0 || ps.error || files.error || ps.stderr || files.stderr) return { status: 1, stdout: '' };
  return { status: 0, stdout: `${ps.stdout}\n${files.stdout}` };
}
