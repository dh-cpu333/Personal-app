# deploy-guard

Claude Code mod. Claude가 프로덕션 배포 명령을 실행하려 하면 멈추고, 브랜치·최신 커밋·미커밋 파일 수·푸시 안 된 커밋 수를 보여준 뒤 확인을 받음. "배포 진행"을 골라야만 실행됨.

- 잡는 명령: `firebase deploy`, `hosting:clone`, `eas update`, `npm run deploy`, `npm run ota` (npx, `node …/firebase.js`, `cd … &&`, `bash -c`, `powershell -Command` 안에 있어도 잡음)
- 안 잡는 것: `--dry-run`, 에뮬레이터, 빌드, preview channel 배포, 직접 만든 스크립트 안의 배포
- 물어볼 화면이 없는 `claude -p` 실행(예: duet-watch)은 기본으로 막음. 허용하려면 옵션 `allowUnattended`를 켬.
- 실수 방지용이고 보안 경계는 아님. 사람이 터미널에서 직접 치는 배포에는 관여하지 않음.

## 설치 (PC)

`/plugin install deploy-guard --marketplace dh-cpu333/Personal-app`

## 확인

`claude plugin validate tools/deploy-guard` · `claude plugin test tools/deploy-guard`
