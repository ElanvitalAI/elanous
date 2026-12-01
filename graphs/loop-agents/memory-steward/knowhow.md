# 메모리 집사 운영 노하우

1. **중복 합침 (N→1)**: 같은 `type` 의 카드가 정규화 본문 일치 또는 토큰 유사도 `dedup_similarity_floor` 이상이면, `pinned` → 최신 `mtime` → 이름 순으로 대표 카드를 고르고 나머지 중복의 고유 줄·링크·핀·횟수를 합친 뒤 중복 원본을 `_steward_archive/` 로 격리한다.
2. **대체·만료 무효화**: `triage.supersededBy` 가 있거나 활성 카드 본문의 `supersedes:` / `대체:` 대상인 카드, 또는 설명의 `만료 <ISO>` 가 현재 시각 이하인 카드는 `_steward_archive/` 로 격리해 `MEMORY.md` 와 턴 회상 노출을 0 으로 유지한다.
3. **코어 블록 상한**: `MEMORY.md` 는 헌장 머리글 구역(낡은 링크 제외) + 핀 카드 + 활성 `crown-` 지시 카드 + 최신 일반 카드 순으로 `core_block_max_lines` · `core_block_max_bytes` 안에서 재작성한다.
4. **원자성과 복구**: 자리별 `.steward.lock` 으로 동시 정리를 막고, 쓰기 전 원본 스냅샷을 확보해 쓰기 실패 시 전량 롤백한다. 중간 크래시로 남은 `.steward.tmp.*` 와 `lock_stale_sec` 경과 잠금은 재기동 시 자동 청소·복구한다.
5. **카나리 회상 검증**: 정리 직후 살아남은 카드마다 실제 `recallSeatMemoriesForTurn` + `buildSeatMemoryIndexBlock` 을 돌려 `canary_recall_hit_rate ≥ 0.95` · `stale_cards = 0` · 상한 준수를 확인한다.
