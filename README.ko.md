# Aside Bridge 한국어 가이드

Telegram에서 `/run example`을 보내면 내 Mac에서 Aside가 실행되고 Telegram으로 결과 알림이 옵니다. 매일 반복하고 싶다면 **Hermes 또는 Paseo 중 한 곳**에 예약하세요. 별도 서버나 npm 패키지는 필요 없습니다.

공식 Aside 제품이 아닙니다. Pro를 활성화하거나 사용량을 늘리지 않습니다. [로컬 CLI](https://aside.com/developers)를 사용할 수 있는 계정이 필요하며 [요금제](https://aside.com/pricing), [이용약관](https://aside.com/policy/terms), 연결한 모델의 비용과 한도는 그대로 적용됩니다.

## 1. 내 봇 연결하기

1. Mac에 Node.js 24 이상을 준비합니다. Aside의 **Settings → Developers**에서 CLI를 설치하고 `aside --version`과 `aside account list`로 사용할 계정을 확인합니다.
2. Telegram [@BotFather](https://t.me/BotFather)에서 `/newbot`을 보내 **새 전용 봇**을 만듭니다. 다른 서비스가 사용 중인 봇은 쓰지 마세요.
3. 다음 명령으로 내려받고 코드를 검토한 뒤 테스트와 설치를 진행합니다.

```bash
git clone https://github.com/sojuhub/aside-bridge.git
cd aside-bridge
node --test bridge.test.mjs
bash setup.sh
```

4. 계정(예: `u0`)을 입력하고, 화면에 보이지 않는 입력란에 봇 토큰을 붙여 넣습니다. 터미널에 뜬 개인 링크를 3분 안에 열어 **Start**를 누릅니다. 먼저 연결한 사람이 소유자가 되므로 링크를 공유하지 마세요.
5. 아래 명령을 실행한 뒤 Telegram에서 `/jobs`, `/run example`, `/status`를 차례로 보내세요. `doctor`는 CLI 설치와 봇 연결만 확인하므로 실제 Aside 화면과 Telegram 회신도 확인하세요.

```bash
node bridge.mjs doctor
node bridge.mjs bot
```

Mac이 켜져 있고 인터넷에 연결되어 있으며 Aside가 열려 있어야 합니다. 터미널에서 Ctrl+C를 누르면 Telegram 수신만 꺼집니다. 외부 예약은 별도로 중지해야 합니다.

## 2. 내 작업 추가하기

`~/.aside-bridge/config.json`의 `jobs`에 다음처럼 항목을 추가하세요. 기존 `example`과 다른 설정은 유지합니다. 파일 저장 후 봇을 재시작하고 `/run news`를 보내세요.

```json
"news": "https://news.ycombinator.com 첫 화면의 상위 기사 3개 제목과 링크를 한국어로 정리해 줘. 게시나 댓글은 하지 마."
```

- **기본 설정:** 등록된 작업만 실행하고 완료 알림만 보냅니다. 원문은 Aside에서 확인합니다.
- `shareAnswers`를 `true`로 바꾸면 답변 앞부분 최대 3,500자를 별도 필터 없이 전송합니다. Telegram 봇 대화는 종단 간 암호화되지 않습니다.
- `allowAsk`를 `true`로 바꾸면 `/ask 오늘 서울 날씨를 찾아줘`처럼 자유롭게 지시할 수 있습니다. Telegram 계정에 로그인된 브라우저 작업 권한을 주는 셈입니다. `guard`도 읽기 전용은 아닙니다. 전용 프로필과 공개 정보 조회를 권장합니다.

## 3. 매일 오전 9시에 실행하기

**Mac의 같은 사용자 계정에서 한 가지만 선택하세요.** 아래 `plan`은 명령을 보여 줄 뿐 등록하지 않습니다. 기존 예약과 중복이 없는지 확인하고, 출력된 명령을 검토한 뒤 Bash에서 한 번만 실행하세요. 설치 경로를 바꾸면 예약도 수정해야 합니다.

**Hermes:** 추가 에이전트 없이 스크립트로 실행합니다. `--timezone`을 지원하는 최신 버전과 실행 중인 스케줄러가 필요합니다.

```bash
hermes cron list
node bridge.mjs plan hermes example 09:00 Asia/Seoul
```

**Paseo:** 매번 새 에이전트를 실행하므로 모델 비용이 추가될 수 있습니다. `codex`를 본인의 제공자로 바꾸세요.

```bash
paseo schedule ls --all
node bridge.mjs plan paseo example 09:00 Asia/Seoul codex
```

등록 후 해당 도구에서 작업 ID·다음 실행 시각·시간대와 첫 실제 회신을 확인하세요. 밴쿠버 기준은 `America/Vancouver`입니다. 같은 작업 이름은 현지 날짜별 한 번만 예약 실행됩니다. 여러 번 실행하거나 누락분을 소급하는 용도가 아닙니다.

**말로 예약하려면:** 설치 폴더의 [SKILL.md](SKILL.md)를 로컬 에이전트에 지정하고 “aside-bridge 스킬로 example을 매일 서울 시간 오전 9시에 Hermes에서 실행하도록 중복 확인 후 예약해 줘”라고 요청하세요. 스킬은 예약 방법을 안내하며 봇 자체에 예약 관리 명령을 추가하지 않습니다.

## 문제가 생겼을 때

- 실행 중에는 다른 작업을 대기열에 넣지 않습니다. `/run`을 새로 보내면 별개 작업입니다.
- `started`에서 멈췄다면 `node bridge.mjs status`로 ID를 확인하세요. 시간 초과 후에도 Aside가 계속 실행될 수 있습니다. 실제 작업이 끝났는지 확인하고 나서만 `node bridge.mjs resolve 실행ID inspected`로 기록을 닫으세요. 재실행하지 않습니다.
- `delivery-unknown`은 전송 여부 미확인입니다. 원본 작업을 반복하지 말고 대화와 Aside 결과부터 확인하세요. `done`은 CLI 정상 종료와 Telegram의 메시지 접수만 뜻합니다.
- 토큰은 `~/.aside-bridge/bot.key`에 평문으로 저장됩니다(권한 600). 설정 폴더를 GitHub나 채팅으로 공유하지 마세요. 유출 시 즉시 BotFather에서 폐기하세요.
- 삭제할 때는 해당 예약과 수신기를 먼저 끄고 토큰을 폐기합니다. 진행 중인 작업이 없는지 확인한 뒤 생성된 Hermes 스크립트, `~/.aside-bridge`와 설치 폴더를 정리합니다.

테스트는 실제 계정 대신 모의 Telegram·CLI·Hermes를 사용합니다. Paseo는 명령 구문을 검사합니다. 실사용 전 각자 환경에서 로그인을 확인하고 예제부터 실행하세요. [영문 상세 안내](README.md)
