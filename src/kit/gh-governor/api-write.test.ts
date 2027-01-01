import { expect, test } from 'bun:test';
import { capsuleShellCommandReject } from '../../worker/capsule-shell-guard.js';
import { ghApiWrite } from './api-write.js';

const p = 'repos/o/r/contents/f';
const writes = [
  `gh api ${p} -X PUT`,
  `gh api -X PUT ${p}`,
  `gh api -XPUT ${p}`,
  `gh api -X=PUT ${p}`,
  `gh api --method=PATCH ${p}`,
  `gh api --method DELETE ${p}`,
  `gh api ${p} -f a=b`,
  `gh api -fa=b ${p}`,
  `gh api ${p} --input -`,
  `gh api ${p} --input=x.json`,
  `gh api ${p} --raw-field a=b`,
  `gh api ${p} --field=a=b`,
  `echo x | gh api ${p} -F a=b`,
  `gh api \\\n ${p} \\\n -X \\\n PUT`,
  `bash -c "gh api -X PUT ${p}"`,
  `echo $(gh api -X PUT ${p})`,
  "echo `gh api -X PUT "+p+"`",
  `X=1 /usr/bin/gh api -iX PUT ${p}`,
  `g'h' ap"i" -X PUT ${p}`,
  `gh api -X "$M" ${p}`,
  `gh api graphql -f query='mutation { a }'`,
  `gh api graphql -F query=@q.graphql`,
  `gh api graphql --input q.json`,
  `if true; then gh api -X PUT ${p}; fi`,
  `bash <<'EOF'\ngh api -X PUT ${p}\nEOF`,
  `gh pr view 1; gh api ${p} -X put`,
  `timeout 5 gh api -X PUT ${p}`,
  `env GH_HOST=example.invalid gh api -X PUT ${p}`,
  `command gh api -X PUT ${p}`,
  `{ gh api -X PUT ${p}; }`,
  `(gh api -X PUT ${p})`,
  `gh api ${p} -X PUT > /tmp/x`,
  `gh api graphql -X DELETE`,
  `gh -R o/r api -X PUT ${p}`,
  `eval "gh api -X PUT ${p}"`,
  `gh api ${p} -qX -X PUT`,
  `gh api -X GET ${p} -X PUT`,
  `env GH_TOKEN=x gh api -X PUT ${p}`,
  `timeout -k 2 5 gh api -X PUT ${p}`,
  `nohup gh api -X PUT ${p}`,
  `nice -n 5 gh api -X PUT ${p}`,
  `env FOO=1 bash -c "gh api -X PUT ${p}"`,
];
const reads = [
  `gh api ${p}`,
  `gh api -X GET ${p} -f a=b`,
  `gh api --method=GET ${p}`,
  `gh api ${p} --jq '.a | .b'`,
  `gh api ${p} -q '.[] | select(.x == "-X PUT")'`,
  `gh api -H 'X-A: PUT' ${p}`,
  `gh api --paginate ${p}`,
  `gh api graphql -f query='{ viewer { login } }'`,
  `gh api graphql -f query='query($o:String!){a}' -f o=x -F n=1`,
  `echo 'gh api -X PUT x'`,
  `echo gh api repos/o/r/contents/f -X PUT`,
  `printf gh api repos/o/r/contents/f -X PUT`,
  `echo bash 'gh api repos/o/r/contents/f -X PUT'`,
  `echo timeout 5 gh api repos/o/r/contents/f -X PUT`,
  `# gh api -X PUT x`,
  `git commit -m "gh api -X PUT ${p}"`,
  `cat > a.md <<'EOF'\ngh api -X PUT x\nEOF`,
  `grep -rn "gh api -X PUT" src`,
  `gh pr view 3 --json state`,
  `bun test src/a.test.ts`,
  `gh api "repos/$R/pulls/3"`,
  `gh api ${p} && rm -f x`,
  `gh api ${p} 2>&1 | head -X`,
  `curl -X PUT http://x`,
  `rg "gh api" -f pats`,
  `echo gh api ${p} -X PUT`,
  `echo bash "gh api -X PUT ${p}"`,
  `printf '%s\\n' gh api ${p} -X PUT`,
  `rg gh api -f pats`,
  `grep -rn gh api -f src`,
  `git commit -m foo gh api -X PUT`,
  `gh issue create --body gh api -X PUT`,
  `X=1 echo gh api -X PUT ${p}`,
  `timeout 5 echo gh api -X PUT ${p}`,
  `env -i FOO=1 printf '%s' gh api -X PUT`,
  `command -v gh api -X PUT`,
  `true gh api -X PUT ${p}`,
];

test('a gh api call that writes is seen wherever its options stand', () => {
  expect(writes.filter(command => ghApiWrite(command) === null)).toEqual([]);
});

test('a call that reads, and words that are no call, are left alone', () => {
  expect(reads.filter(command => ghApiWrite(command) !== null)).toEqual([]);
});

test('the capsule refuses the writes and lets the reads through', () => {
  expect(writes.filter(command => !capsuleShellCommandReject(command, process.cwd())?.includes('workspace-requires-child-harness'))).toEqual([]);
  expect(reads.map(command => capsuleShellCommandReject(command, process.cwd())).filter(answer => answer?.includes('GitHub'))).toEqual([]);
});

test('capsule distinguishes command arguments from writes with the last method', () => {
  expect(capsuleShellCommandReject('true gh api repos/o/r/contents/f -X PUT', process.cwd())).toBeNull();
  expect(capsuleShellCommandReject('env FOO=1 bash -c "gh api repos/o/r/contents/f -X GET -X PUT"', process.cwd())).toContain('workspace-requires-child-harness');
  expect(ghApiWrite('gh api repos/o/r/contents/f -X GET -X PUT')).toBe('PUT');
  expect(ghApiWrite('gh api repos/o/r/contents/f -X PUT -X GET')).toBeNull();
});
