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

/** What a server runs for one plan. A draft is measured merged with main; a merged pull request is measured on main itself. */
export function clockCheckScript({ pr, head, plan, merged, src, pathEnv, quote }: { readonly pr: number; readonly head: string; readonly plan: ClockCheckPlan; readonly merged?: true;
  readonly src: string; readonly pathEnv: string; readonly quote: (s: string) => string }): string {
  const tests = plan.tests.map(quote).join(' ');
  // On main every check runs to its end: the rest names what is open, not only the first of it.
  const each = (list: string): string => `printf '"%s",' $${list} | sed 's/,$//;s/^""$//'`;
  const onMain = ['tests=true; red=; unread=', ...(plan.tests.length ? [`bun test ${tests} > "$tmp/tests.log" 2>&1 && grep -Eq '(^|[[:space:]])[1-9][0-9]* pass' "$tmp/tests.log" || tests=false`, 'cat "$tmp/tests.log"'] : []),
    ...plan.scenes.map(scene => `code=0; bun bin/elanous.mjs sim run ${quote(scene)} || code=$?; case $code in 0) ;; 69) unread="$unread ${scene}";; *) red="$red ${scene}";; esac`),
    'ok=true; [ -z "$red$unread" ] || ok=false', `printf '{"head":"${head}","tests":%s,"scene":%s,"red":[%s],"unread":[%s]}\\n' "$tests" "$ok" "$(${each('red')})" "$(${each('unread')})"`];
  const scenes = plan.scenes.map(scene => `bun bin/elanous.mjs sim run ${quote(scene)} || { printf '%s\\n' '${JSON.stringify({ head, tests: true, scene: false })}'; exit 0; }`).join('\n');
  return [
    'set -eu', pathEnv,
    'tmp=$(mktemp -d "${TMPDIR:-/tmp}/eln-clock-check.XXXXXXXX")',
    'trap \'rm -rf "$tmp"\' EXIT',
    `src=${src}`,
    'git clone -q --shared --no-checkout "$src" "$tmp/repo"',
    'cd "$tmp/repo"',
    'url=$(git -C "$src" remote get-url origin)',
    'git remote set-url origin "$url"',
    'git fetch -q origin +refs/heads/main:refs/remotes/origin/main',
    ...(merged ? ['git checkout -q --detach origin/main'] : [`git fetch -q origin pull/${pr}/head`,
    `test "$(git rev-parse FETCH_HEAD)" = '${head}'`,
    'git checkout -q --detach FETCH_HEAD',
    'git config user.name elanous-clock-check',
    'git config user.email clock-check@elanous.invalid',
    `git merge -q --no-commit --no-ff origin/main || { printf '%s\\n' '${JSON.stringify({ head, tests: false, scene: false })}'; exit 0; }`]),
    'test -d "$src/node_modules"',
    'command -v bun >/dev/null',
    'ln -s "$src/node_modules" node_modules',
    ...(merged ? onMain : [...(plan.tests.length ? [`bun test ${tests} > "$tmp/tests.log" 2>&1 || { cat "$tmp/tests.log"; printf '%s\\n' '${JSON.stringify({ head, tests: false, scene: false })}'; exit 0; }`,
    'cat "$tmp/tests.log"',
    `grep -Eq '(^|[[:space:]])[1-9][0-9]* pass' "$tmp/tests.log" || { printf '%s\\n' '${JSON.stringify({ head, tests: false, scene: false })}'; exit 0; }`] : []),
    scenes,
    `printf '%s\\n' '${JSON.stringify({ head, tests: true, scene: true })}'`]),
  ].join('\n');
}
