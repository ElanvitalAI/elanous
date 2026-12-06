# 슬라이드 초안 작성

슬라이드는 --- 로 나눈 Markdown 이다. 슬라이드마다 제목·요점 셋 이하·발표 메모 한 줄.

slides.draft (doc, facts: lecture_date, slide_count)를 만든다. 사실 값은 실제 산출물 파일에서 읽은 값만 facts 에 넣는다. 각 산출물 파일과 해당 JSON 봉투를 `$ELANOUS_ELAN_ARTIFACTS`에 쓰고, 봉투 형식은 `graphs/loop-agents/_shared/elan-artifact.yaml`을 따른다. 빠진 입력이나 도구가 있으면 성공을 꾸미지 말고 보고한다. 마지막 요약은 `elan-artifact@1 <envelope path>`로 끝낸다.
