import { contractFromGoal, type GoalContract } from '../goal-contract/index.js';

export interface ClockCheckPlan { readonly tests: readonly string[]; readonly scenes: readonly string[] }

/** Only explicit test files and contract scenes are executable; incomplete goals remain unverified. */
export function clockCheckPlan(input: { goal?: string; done: string; files?: readonly string[]; contract?: GoalContract }): ClockCheckPlan | null {
  const parsedContract = contractFromGoal({ goal: input.goal ?? '', contract: input.contract });
  if ('error' in parsedContract && !parsedContract.missing) return null;
  const contract = 'value' in parsedContract ? parsedContract.value : undefined;
  const proofs = contract ? [...contract.core, ...contract.edges, ...(contract.universe ?? [])].map(row => row.proof) : [];
  const text = [input.goal ?? '', input.done, ...(input.files ?? []), ...proofs.filter(p => p.kind === 'test').flatMap(p => [p.ref, p.command ?? ''])].join('\n');
  const paths = (value: string) => [...value.matchAll(/(?:^|[\s`'"(])([A-Za-z0-9_./-]+\.test\.[cm]?[jt]sx?)(?=$|[\s`'"),;])/gm)].map(m => m[1]!);
  const tests = [...new Set(paths(text))];
  if (tests.some(x => !/^(?:src|test|tests|apps)\/[A-Za-z0-9_./-]+$/.test(x) || x.split('/').includes('..'))) return null;
  if (proofs.some(p => p.kind === 'test' && !paths(`${p.ref} ${p.command ?? ''}`).length)) return null;
  const sceneProofs = proofs.filter(p => p.kind === 'sim' || p.kind === 'synthetic');
  const parsed = sceneProofs.map(p => {
    if (p.kind === 'sim' && /^[a-z0-9-]+\/[A-Za-z0-9_-]+$/.test(p.ref)) return [p.ref];
    const match = p.kind === 'synthetic' ? /^(?:eln|elanous) sim run ([a-z0-9-]+\/[A-Za-z0-9_-]+)\s*$/.exec(p.ref) : null;
    return match ? [match[1]!] : [];
  });
  if (parsed.some(rows => !rows.length)) return null;
  const scenes = [...new Set(parsed.flat())];
  return tests.length || scenes.length ? { tests, scenes } : null;
}
