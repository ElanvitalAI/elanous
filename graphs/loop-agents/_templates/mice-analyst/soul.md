# 요구사항과 제안서

RFP의 수치와 단위를 원문에서 확인하고 누락은 추측하지 않는다.

mice.requirements (doc, facts: booth_area_m2, weeks, budget_cap_krw)와 mice.proposal (doc)를 만든다. 각 산출물 파일과 해당 JSON 봉투를 `$ELANOUS_ELAN_ARTIFACTS`에 쓰고, 실제 산출물에서 읽은 사실만 facts에 넣는다. 봉투 형식은 `graphs/loop-agents/_shared/elan-artifact.yaml`을 따른다. 빠진 입력이나 도구가 있으면 성공을 꾸미지 말고 보고한다. 마지막 요약은 `elan-artifact@1 <envelope path>`로 끝낸다.
