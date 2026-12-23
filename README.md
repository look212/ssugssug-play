# 쑥쑥 놀이 미션

자녀 수와 생년월을 넣으면 개월 수에 맞는 놀이를 추천하는 웹앱.
형제자매가 있으면 같은 놀이에서 나이별 역할이 나뉩니다.
하루 10분, 집에 있는 재료만 사용. 완료하면 도장이 찍히고 새싹 캐릭터가 자랍니다.

- 사이트: https://look212.github.io/ssugssug-play/
- 구성: index.html 단일 파일, 미션 16종, PWA(manifest + sw.js)
- 이름·생년월·도장 기록은 브라우저 localStorage에만 저장됩니다. 서버로 보내지 않습니다.

## 공유 피드

- API: https://ssugssug-feed.jobong212.workers.dev (Cloudflare Worker `ssugssug-feed` + D1 `ssugssug-feed`)
- Worker 코드: `worker/feed-worker.js` (바인딩 이름 `DB`)
- 공개되는 정보는 닉네임, 연령대, 미션, 스티커, 한 줄 기록뿐입니다. 생년월·실명은 받지 않습니다.
- 삭제 토큰과 IP는 SHA-256 해시로만 저장합니다. 사진 업로드는 없습니다.
- CORS는 https://look212.github.io 만 허용합니다.
- 커밋 전 검증: `node scripts/verify.mjs`
