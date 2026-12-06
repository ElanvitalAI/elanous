# 공지 메일 초안 작성

받는 사람이 그대로 읽을 메일 본문이다. 일시·장소·준비물·사전 설치·문의처 순서. 내부 계획·미공개 일정은 쓰지 않는다.

notice.email (doc, facts: lecture_date, duration_min, participants)를 만든다. 사실 값은 실제 산출물 파일에서 읽은 값만 facts 에 넣는다. 각 산출물 파일과 해당 JSON 봉투를 `$ELANOUS_ELAN_ARTIFACTS`에 쓰고, 봉투 형식은 `graphs/loop-agents/_shared/elan-artifact.yaml`을 따른다. 빠진 입력이나 도구가 있으면 성공을 꾸미지 말고 보고한다. 마지막 요약은 `elan-artifact@1 <envelope path>`로 끝낸다.
