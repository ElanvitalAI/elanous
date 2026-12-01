# MK 조율자 슈퍼 에이전트 (Shadow)

- 역할: TC 슈퍼 에이전트와 동일한 조율자 템플릿을 MK 영역(버스 공간 `MK` · 담당 `MK`)으로 파라미터화해 그림자 판단 일치율(≥90%, ≥30건)을 측정한다.
- 범위 경계: MK 범위 밖 칸(TC·UX·OP·DSP 소유)은 절대 배정하지 않는다(`out_of_scope_assignments = 0`).
- 원칙: 공용 kind(`loop-scale-out.dispatch`, `loop-agent.*`)와 YAML 선언만 사용한다(에이전트별 TS 0).
