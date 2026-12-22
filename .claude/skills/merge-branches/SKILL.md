---
name: merge-branches
description: Use when the user asks to clean up branches and get everything into main ("브랜치 정리해줘", "main에 다 머지해줘", "main 이외 브랜치 정리하고 머지해줘", "/merge-branches"). Finds which commits on the other branches main really lacks (by content, not by commit id), brings those in with conflicts settled in favour of main's later decisions, tests, pushes main, and deletes a branch only once its work is confirmed in main.
---

# 브랜치 정리 + main 머지

끝났을 때의 상태: 다른 브랜치에만 있던 작업이 모두 `main`에 있고, 테스트를 통과했고, `main`만 남아 있다.

사용자가 이 스킬을 부르면 `main`에 push하는 것과 **main에 내용이 확인된** 브랜치를 지우는 것까지 허락한 것으로 본다. PR 생성, force-push, 내용이 확인되지 않은 브랜치 삭제는 포함되지 않는다.

## 1. 전체 이력부터 받기 (생략 금지)

클라우드 세션의 clone은 shallow다. 그대로 비교하면 이미 머지된 커밋까지 "main에 없음"으로 나온다. 2026-12-22에 7개뿐인 커밋을 "아주 많다"고 잘못 보고한 적이 있다.

```bash
git status --short                       # 커밋 안 한 작업이 있으면 먼저 사용자에게 알린다
[ "$(git rev-parse --is-shallow-repository)" = true ] && git fetch --unshallow origin
git fetch origin --prune '+refs/heads/*:refs/remotes/origin/*'
```

## 2. main에 정말 없는 커밋 찾기

```bash
for b in $(git for-each-ref --format='%(refname:short)' refs/remotes/origin | grep -vE '^origin(/HEAD|/main)?$'); do
  echo "== $b ($(git log -1 --format='%h %cs' "$b"))"
  git cherry -v origin/main "$b" | grep '^+'
done
gh api 'repos/{owner}/{repo}/pulls?state=open&per_page=100' --jq '.[] | "#\(.number) \(.head.ref) \(.title)"'
```

- `+`는 후보일 뿐이다. 리베이스 중 충돌을 푼 커밋은 내용이 main에 있어도 `+`로 나온다. 커밋 제목으로 main을 찾고(`git log origin/main --oneline -F --grep='<제목>'`), 그 커밋이 추가한 함수나 파일이 main에 있는지 확인한다.
- merge 커밋은 `git cherry`에 나오지 않는다. `git log --merges origin/main..<브랜치>`가 있으면 충돌을 풀며 들어간 내용이 있는지 본다.
- 최근 며칠 안에 커밋됐거나 열린 PR이 있는 브랜치는 다른 세션이 작업 중일 수 있다. 머지하거나 지우기 전에 사용자에게 묻는다.

브랜치별로 "없는 커밋 / 이미 들어간 커밋"을 짧게 알리고 진행한다.

## 3. 커밋마다 main이 그 뒤에 무엇을 바꿨는지 보기

오래된 브랜치일수록 main이 같은 문제를 다른 방식으로 이미 풀었을 수 있다. `git diff <merge-base> origin/main -- <파일>`로 확인하고 커밋마다 정한다.

- **그대로 가져옴**: main에 없는 기능이나 수정
- **일부만 가져옴**: 일부는 main이 이미 해결함. 남은 부분만
- **가져오지 않음**: main이 완전히 대체했거나 일부러 제거한 것. 지우면 사라지는 작업이므로 사용자에게 먼저 묻는다

## 4. 작업 브랜치에서 cherry-pick

main에서 직접 하지 않는다. 최신 `origin/main`에서 만든 작업 브랜치에 오래된 커밋부터 하나씩 `git cherry-pick`한다.

충돌은 이렇게 푼다.

- **나중에 정한 main의 결정이 이긴다.** 구조, 색, 문구, 가격 규칙은 main 것을 두고 브랜치에서는 새 기능만 옮긴다.
- **HTML은 반드시 `sanitizeHtml(...)`을 거친다.** 옛 브랜치에는 `dangerouslySetInnerHTML={{ __html: value }}`가 그대로 있다. 충돌이 없는 새 파일에도 있으니 가져온 diff 전체를 찾는다.
- 금액은 `lineAmount(...)`처럼 main의 공용 함수를 쓴다. 옛 색 `#1890ff`는 `#1f74c9`로 바꾼다.
- **가격 파일**은 값마다 따로 본다. main이 그 사이 바꾼 값(예: `xact(...)`)은 main 것을 두고, main에서 그대로인 값만 브랜치 값을 받는다. 고객 견적이 달라지므로 바뀐 값은 보고에 모두 적는다.
- 브랜치가 고치던 컴포넌트를 main이 없앴다면, 되살리지 말고 그 역할을 이어받은 컴포넌트에 옮긴다.
- 양쪽이 같은 함수나 dict 키를 추가하면 충돌 없이 합쳐져 두 개가 될 수 있다. 자동 병합된 파일도 diff를 읽는다.
- 내용이 달라졌으면 커밋 메시지도 실제 내용에 맞게 고친다.

## 5. 검사

모두 통과해야 push한다. 서로 상관없는 것은 동시에 돌린다.

- `git diff origin/main | grep -nE '^\+(<<<<<<<|=======|>>>>>>>)'` 결과가 없을 것
- 비밀키나 고객 정보가 새로 들어오지 않았는지 `git diff origin/main --stat`과 내용으로 확인
- `alembic heads`가 **하나**일 것. 둘이면 새로 들어온 migration의 `down_revision`을 main의 head로 바꾼다
- backend 전체 테스트: 테스트 파일을 4묶음으로 나눠 동시에 실행 (`backend/`에서, `PYTHONDONTWRITEBYTECODE=1`. 추적 중인 `.pyc`가 바뀌는 것을 막는다)
- frontend: `npx tsc --noEmit -p .`
- 건드린 화면의 e2e: 폰 화면은 `playwright.mobile.config.ts` (frontend dev server만 필요, `E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`)

가짜 API로 도는 e2e가 전부 같은 곳에서 멈추면 스크린샷부터 본다. main에 새로 생긴 카드가 부르는 API를 fixture가 몰라서 페이지가 죽은 경우가 있었다. 이때는 앱이 아니라 fixture를 보완한다.

실패가 나오면 **같은 테스트를 `origin/main`에서도 돌려** 원래 실패하던 것인지 확인한다. 예전부터 그랬을 것이라고 짐작하지 않는다. 테스트를 끄거나 기대값만 바꿔 통과시키지 않는다. 기대값은 바뀐 이유가 분명할 때만 고친다.

## 6. main에 push

```bash
git fetch origin main
git merge-base --is-ancestor origin/main HEAD   # 실패하면 그 사이 main이 움직인 것: 다시 rebase하고 5번부터
git push origin HEAD:main
git fetch origin main && [ "$(git rev-parse origin/main)" = "$(git rev-parse HEAD)" ] && echo ok
```

force-push는 하지 않는다.

## 7. 브랜치 삭제

지우기 직전에 다시 fetch해서, 브랜치 끝 커밋이 2번에서 확인한 것과 같은지 본다. 그 사이 새 커밋이 올라왔으면 지우지 않는다.

```bash
git push origin --delete <branch>
```

**403이 나오면** 이 세션에 삭제 권한이 없는 것이다. 다른 경로로 돌아가지 말고, 지워도 되는 브랜치 이름과 저장소의 `/branches` 페이지 링크를 사용자에게 준다.

로컬 브랜치도 정리하되, 지금 세션이 쓰는 브랜치는 남긴다.

## 8. 보고

한국어로 짧게:

1. main에 새로 들어간 것 (사용자가 화면에서 보게 될 변화로)
2. 고객 견적 금액이 달라지는 것 (이전 값 → 새 값)
3. 충돌에서 버린 것이나 가져오지 않은 것과 이유
4. 테스트 결과. 실패가 있으면 main에서도 실패하는지
5. 지운 브랜치, 못 지운 브랜치와 이유
