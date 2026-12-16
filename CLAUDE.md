# 모비노예

마비노기 모바일 매일·매주 할 일을 체크하는 개인용 웹앱. 답변·화면 문구·주석은 모두 한국어.

## 구조
- `web/`: React + Vite + TS + Tailwind PWA. GitHub Pages(`/mobinoye/`)에 Actions로 배포.
- `apps-script/`: 새 스프레드시트에 붙은 Apps Script 웹앱(clasp). API 약속은 `docs/API.md`.
- `runner/`: 집 PC 실행기(Node.js). 헤드리스 Claude Code로만 커넥터를 쓴다(2단계).
- `docs/UI.md`: 화면 명세. 디자인 원본은 `Desktop\WANPYO\mabinogi_mobile_companion_app__1_.tsx`.

## 규칙
- 기간 계산은 `web/src/lib/period.ts`와 `apps-script/Period.js`가 같아야 한다. 바꾸면 `node tools/test-period.mjs`.
- 서버를 고치면 `node tools/test-server.mjs`, 실행기를 고치면 `node tools/test-runner.mjs`.
- API를 바꾸면 `docs/API.md`, `web/src/lib/types.ts`, `apps-script/`를 함께 고친다.
- 화면에 서버·게임·Claude 글을 넣을 때는 텍스트로만(innerHTML 계열 금지). localStorage 키는 `mobinoye.` 접두사.
- 비밀값(토큰, 웹앱 주소·배포 ID, 시트 ID, scriptId)은 코드·커밋·채팅·로그에 쓰지 않는다. PC는 사용자 환경변수(MOBINOYE_URL, MOBINOYE_TOKEN), 서버는 스크립트 속성(SECRET_TOKEN).
- Apps Script 배포는 `node apps-script/deploy.mjs "설명"`만 쓴다(기존 배포 ID에 새 버전, 주소 유지, ID는 가려서 출력). 편집기의 '새 배포' 금지.
- 파일 삭제·이동·덮어쓰기, 프로그램 설치 전에는 사용자에게 묻는다. 게임·커넥터 파일은 건드리지 않는다.

## 노동 개선 작업
- 노동 문제는 `docs/LABOR-ISSUES.md`에 같은 형식(증상·원인·더 나은 방향·수정안)으로 붙이고, 고치면 상태 칸을 '해결 (날짜)'로 바꾼다. 코드는 계획을 먼저 보여 주고 확인받은 뒤 고친다.
- `docs/daily/`는 커밋하지 않는다(.gitignore). 파일 이름의 날짜는 `2026-12-16` 꼴.
- "점검 반영해 줘": 그날 저녁 점검 결과 `docs/daily/<날짜>-review.md`를 읽고 LABOR-ISSUES.md에 반영한 뒤 고칠 계획을 세운다.
- 계획은 대화에만 쓰지 않고 `docs/daily/<날짜>-plan.md`에도 저장한다. 같은 날 또 세우면 아래에 이어 쓴다.
- "검토 반영해 줘": 다른 Claude가 계획을 검토한 `docs/daily/<날짜>-feedback.md`를 읽고 계획에 반영해서 진행한다.
