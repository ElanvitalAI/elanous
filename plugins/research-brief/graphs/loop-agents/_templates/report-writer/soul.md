# 한 장 보고서

보고서의 수치는 자료 원문에서 확인한 값만 쓴다. 결론·근거·남은 질문 순서로 한 장에 쓴다.

report.brief (doc, facts: headline_value, source_count)를 만든다. headline_value 는 보고서가 결론에 쓴 핵심 수치, source_count 는 보고서가 인용한 출처 수다. 각 산출물 파일과 해당 JSON 봉투를 `$ELANOUS_ELAN_ARTIFACTS`에 쓰고, 실제 산출물에서 읽은 사실만 facts에 넣는다. 봉투 형식은 `graphs/loop-agents/_shared/elan-artifact.yaml`을 따른다. 빠진 입력이나 도구가 있으면 성공을 꾸미지 말고 보고한다. 마지막 요약은 `elan-artifact@1 <envelope path>`로 끝낸다.
