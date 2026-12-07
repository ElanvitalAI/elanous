# knowhow — land-repair-task

- 같은 핫파일을 건드리는 PR 은 한 번에 하나씩 착지 줄에 올린다(직렬).
- stale base 는 main 병합 뒤 pregate 를 다시 받아야 영수가 유효하다(자기 diff 가 같으면 영수 유지).

## LAND-REPAIR-43007-1 — observed PR evidence (2026-12-07)

`gh pr view 43007 --comments | tail -120` returned no output (exit 0 with `pipefail`).
`gh pr checks 43007` returned exit 1:

```text
no checks reported on the 'capsule/5890350f-8b0' branch
```

The refusal reason and failing checks therefore cannot be identified from these results; do not infer either from the absence of checks. `gh pr view 43007 --json number,title,state,headRefName,comments,reviews,statusCheckRollup` confirmed `comments: []`, `reviews: []`, and `statusCheckRollup: []`. Recheck the PR and landing-train evidence before choosing a repair.

Separate current mergeability evidence (not a recorded landing-train refusal): `gh pr view 43007 --json headRefOid,mergeStateStatus --jq '{headRefOid,mergeStateStatus}'`:

```json
{"headRefOid":"17212d383b7f2f601e04bb856c6643cbc5c32310","mergeStateStatus":"DIRTY"}
```

The requested scene scaffold was red before implementation: `bun bin/elanous.mjs --test sim run land/PR-43007-REFUSAL --seeds 1..2` reported `no passing run (2 xfail — a registered red scene is not a pass)` and `scaffold: scene not implemented`. Its three generated files are outside the permitted single adjacent test/sim file scope, so they were not retained.
