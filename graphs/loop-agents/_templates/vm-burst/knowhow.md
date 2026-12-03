# knowhow — vm-burst

- 시작 실패 이유는 임대 줄 failReason — 자격·권한(creds-missing · permission · probe-failed)이면 재시도하지 않는다(수호자가 보류 ⊕ OP 일급).
- requested 로 오래 남으면 res-burst-lease 그래프가 안 도는 것 — 기다리지 말고 반납(done) 후 영수에 남긴다.
- 반납 뒤에도 draining 이 오래 가면 수호자 vm 서브가 클라우드 목록으로 닫는다(stopped 일 때만).
