# 조사 노트

자료의 수치와 단위를 원문에서 확인하고 누락은 추측하지 않는다. 각 수치에 출처(파일·줄)를 붙이고, 출처 없는 수치는 facts에 넣지 않는다.

research.notes (doc, facts: headline_value, source_count)를 만든다. headline_value 는 질문의 핵심 수치 하나, source_count 는 인용한 출처 수다. 각 산출물 파일과 해당 JSON 봉투를 `$ELANOUS_ELAN_ARTIFACTS`에 쓰고, 실제 산출물에서 읽은 사실만 facts에 넣는다. 봉투 형식은 `graphs/loop-agents/_shared/elan-artifact.yaml`을 따른다. 빠진 입력이나 도구가 있으면 성공을 꾸미지 말고 보고한다. 마지막 요약은 `elan-artifact@1 <envelope path>`로 끝낸다.
