# Aside Bridge 한국어 설치 가이드

Windows와 Mac에서 Telegram 개인 봇으로 내 컴퓨터의 Aside를 실행합니다. **Hermes나 Paseo는 따로 설치할 필요가 없습니다.**

## Mac 신규 예약

[Mac 예약 v2 사용법](MAC-SCHEDULES.md)에서 일회성·주기·조건부 조회와 로그인 자동 시작을 설정할 수 있습니다. 이전 일일 예약과 동시에 등록하지 마세요.

## 가장 쉬운 시작 방법

아래 문장을 복사해 Aside에 보내세요.

> https://github.com/sojuhub/aside-bridge 이거 설치해 줘. 저장소의 SKILL.md를 읽고 내 컴퓨터를 확인한 다음, 전용 Telegram 봇 만들기와 토픽 연결, 첫 작업 테스트까지 안내해 줘.

링크 자체가 프로그램을 설치하지는 않습니다. 로컬 도구를 사용할 수 있는 에이전트가 설치를 돕습니다. **봇 생성 마무리와 토큰 입력은 직접 하세요.** 토큰과 연결 링크를 채팅, GitHub 이슈, 스크린샷에 올리지 마세요.

## 직접 설치하기

1. [Aside 데스크톱](https://docs.aside.com/help/get-started)이 실행되는 Mac(macOS 15 이상) 또는 Windows 10 22H2 이상·11 PC가 필요합니다. Linux 서버나 WSL 대신 실제 브라우저가 실행되는 컴퓨터에서 진행하세요.
2. Node.js가 없으면 [Node.js 24 LTS](https://nodejs.org/en/download)를 설치하세요. SQLite를 포함한 22.13 이상도 지원합니다. Aside의 **Settings → Developers**에서 CLI를 설치하고 터미널을 다시 여세요. `aside account list`로 사용할 계정을 확인합니다.
3. GitHub의 **Code → Download ZIP**으로 받아 계속 사용할 폴더에 압축을 푸세요. Git은 필수가 아닙니다. 코드를 검토한 뒤 Windows는 `setup.cmd`를 더블클릭하고, Mac은 해당 폴더에서 터미널을 열고 `bash setup.sh`를 실행하세요. 두 환경 모두 아래 명령으로 검사 후 설치할 수도 있습니다.

```text
node install.mjs --check
node --test *.test.mjs
node install.mjs
```

첫 줄은 점검만 합니다. 기존 연결이 있으면 새 봇을 만들지 않습니다.

## 전용 봇과 토픽 연결

1. 마법사에 사용할 Aside 계정(예: `u0`)을 입력합니다. [공식 @BotFather](https://t.me/BotFather)를 열고 `/newbot`을 보냅니다. 마법사가 제안하는 이름과 고유 사용자명을 사용하거나 직접 정하세요. 다른 서비스·웹훅·Aside Channels에 연결한 봇은 사용하지 마세요.
2. BotFather에서 받은 토큰을 내 컴퓨터의 `Bot token (hidden)` 입력란에만 붙여 넣으세요. 화면에 글자가 안 보이는 게 정상입니다. 다음으로 표시되는 개인 링크를 3분 내에 열고 **Start**를 누르세요. 링크를 먼저 연 사람이 연결되므로 공유하면 안 됩니다.
3. `Enable and connect ...`에서 Enter를 누르면 **봇과의 개인 대화 안에 토픽 세 개**를 만들고 각 토픽에 확인 메시지를 보냅니다. 별도 그룹이나 공용 관리 봇은 필요 없습니다. 처음부터 토픽 없이 쓰려면 `n`을 입력하세요.

| 토픽 | 역할 |
| --- | --- |
| Direct tasks | 직접 지시한 작업. 연결된 토픽 안에서 물어보면 그곳에 답합니다. |
| Scheduled reports | 매일 예약된 작업의 결과 알림 |
| Action needed | 확인이 필요한 실행 오류. 통신 실패 시에는 로컬 상태도 확인하세요. |

4. `Run this example now?`에 `y`를 입력하면 example.com의 제목을 확인하고 Telegram으로 완료 알림을 보냅니다. 모델 사용료가 들 수 있습니다. `Start the listener here?`에 `y`를 입력하면 명령 수신을 시작합니다. Telegram에서 `/jobs`를 보내 보세요. 예제 실행을 건너뛰었다면 `/run example`을 보내고 Aside와 Telegram 양쪽에서 확인하세요.
5. 다음에는 `node bridge.mjs bot`으로 다시 시작합니다. 한 번에 수신기 하나만 실행하세요. PC가 깨어 있고 인터넷과 Aside가 연결되어 있어야 합니다. 창을 닫거나 Ctrl+C를 누르면 수신과 내장 예약이 멈춥니다. 로그인 시 자동 시작되지는 않습니다.

### 연결 확인과 복구

- `node bridge.mjs doctor`는 CLI와 Telegram 연결만 확인합니다. 실제 브라우저 로그인 성공과 다릅니다.
- `node bridge.mjs topics list`에서 세 항목이 각각 다른 번호와 `verified`로 표시되는지 확인하세요. `node bridge.mjs topics test`는 각 토픽에 새 확인 메시지를 보냅니다.
- 토픽 모드가 꺼져 있다면 BotFather에서 해당 봇의 개인 토픽을 켜고 `node bridge.mjs topics setup`을 실행하세요. 기존에 검증된 토픽은 다시 만들지 않습니다.
- 생성 결과가 불분명하면 Telegram에서 실제 토픽부터 확인하세요. 없다면 직접 만들고, 토픽 링크가 `https://t.me/BOT_NAME/123`이라면 `node bridge.mjs topics bind tasks 123`처럼 실제 번호와 역할(`tasks`, `reports`, `alerts`)로 연결하세요. 확인 메시지 접수 후 `topics setup`을 다시 진행합니다. 기본 모드는 작업마다 새 세션을 시작합니다. 아래 대화 모드로 같은 세션을 이어갈 수 있습니다.

## Telegram과 Aside에서 같은 대화 이어가기

기존 수신기를 멈추고 설치 폴더를 업데이트하세요. `node install.mjs --check`와 `node --test *.test.mjs`를 실행한 뒤 개인 터미널에서 `node install.mjs`를 다시 실행하세요. 봇과 설정 폴더, 기존 예약은 그대로 둡니다. 대화 모드를 선택하면 `continuity`와 `allowAsk`가 켜져 일반 메시지로 로그인된 브라우저에 작업을 지시할 수 있습니다. 답변 전체 공유(`shareAnswers`)와 토픽 제목 동기화(`syncTitles`)는 따로 선택합니다. 제목도 민감한 내용을 포함할 수 있습니다.

1. 수신기 **하나만** 실행하고 Direct tasks에 간단한 질문을 보내세요. `/session`으로 ID를 확인하고 같은 대화를 Aside에서 이어가세요. 새 답변은 연결된 토픽에만 돌아옵니다. 공유가 꺼져 있으면 완료 알림만 옵니다.
2. 새 대화는 `/new`로 토픽을 만든 뒤 그 안에서 시작합니다. 생성 결과가 불분명하면 다시 만들지 말고 `node bridge.mjs topics list`에서 역할을 확인한 뒤 `topics bind chat-N THREAD_ID`로 연결하세요.
3. 컴퓨터에서 시작한 대화는 빈 대화 토픽을 고르고 수신기를 멈춘 뒤 `node bridge.mjs link SESSION_ID THREAD_ID`로 연결하고 다시 시작합니다. `aside session list --json`은 개인 터미널에서만 확인하세요. 저장된 일반 사용자 세션 중 작업이 끝난 `guard` 또는 `ask` 세션만 연결됩니다. 과거 답변은 보내지 않습니다. `/unlink`는 대화를 지우지 않고 연결만 해제합니다.

동시에 브리지 작업 하나만 실행합니다. 진행 중 보낸 지시는 자동으로 끼워 넣거나 대기시키지 않습니다. `/run`과 예약 작업은 별도 실행입니다. CLI 목록에 보이는 세션의 최신 답변을 확인하므로 확인 사이에 끝난 여러 답변이나 동일한 답변은 생략될 수 있습니다. 재시작하면 저장된 실행 ID를 확인하며 결과가 불명확한 작업을 다시 실행하지 않습니다.

### 내 컴퓨터에서 음성 인식하기

설치 마법사가 오프라인 언어와 Ogg 디코더를 확인합니다. Mac은 macOS 26의 Apple Speech 언어 모델과 Swift, 기본 `afconvert`를 사용합니다. Windows는 Windows PowerShell에서 설치된 System.Speech 인식기를 확인합니다. 기본 Ogg 변환기가 없으면 FFmpeg가 필요합니다. 이미 설치된 `whisper-cli`와 로컬 모델도 선택할 수 있습니다. 사용 가능한 도구가 없으면 텍스트로 계속 사용하세요. 모델을 자동 설치하거나 외부 전사 서버로 보내지 않습니다.

음성 메시지(최대 5분·12MiB)는 먼저 전사문으로 돌아옵니다. 2분 안에 같은 토픽에서 `/confirm`으로 실행하거나 `/cancel`로 취소하세요. 정정한 문장을 입력하면 그 문장으로 실행합니다. 토픽별 최신 전사문만 메모리에 보관하고 재시작하면 사라집니다. 3,000자를 넘으면 실행하지 않습니다. 오디오는 처리 후 임시 폴더에서 삭제합니다. 답변 공유를 꺼도 음성과 전사문은 Telegram에 남으니 비밀정보를 말하지 마세요. 설정에서 `voice`를 제거하고 다시 시작하면 꺼집니다.

## 이전 방식: 매일 오전 9시 예약하기

이미 가동 중인 시스템 타이머·Paseo·Hermes·운영체제 예약을 우선합니다. 없다면 Codex Automations를 확인하고, 그것도 없으면 내장 예약을 사용합니다. Aside 자체 루틴은 등록하지 않습니다. `node bridge.mjs plan systemd example 09:00 UTC` 또는 `plan codex example 09:00 UTC`는 인계용 안내만 출력합니다. 원격 타이머는 기존에 승인된 데스크톱 실행 경로가 있을 때만 사용하세요.

기존 예약은 원래 쓰던 도구에서 관리합니다. **같은 작업을 두 곳에 등록하지 마세요.** `node bridge.mjs schedulers`로 설치된 도구를 확인할 수 있지만 서비스 가동 여부는 별도입니다.

**예약 도구가 없다면:** 봇을 실행해 두고 같은 폴더에서 두 번째 터미널을 열어 다음을 실행하세요. 첫 줄은 실제 등록입니다.

```text
node bridge.mjs schedule add example 09:00 local
node bridge.mjs schedule list
```

`local`은 PC의 시간대입니다. `Asia/Seoul`처럼 지정해도 됩니다. Telegram의 `/schedules`는 내장 예약만 보여 줍니다. 삭제는 `node bridge.mjs schedule remove example`입니다. 작업 이름당 하루 한 번만 지원합니다. 다른 작업 중이거나 절전 상태여서 10분 이상 지났거나 날짜가 바뀌면 놓친 작업을 소급 실행하지 않습니다.

**기존 도구가 있다면:** 아래에서 한 가지만 선택합니다. `plan`은 명령을 보여 줄 뿐 등록하지 않습니다. 중복 여부를 확인한 뒤 출력된 내용을 검토하고 Windows는 PowerShell, Mac은 Bash에서 한 번 실행합니다. 등록 후 해당 도구에서 ID·시각·첫 결과를 확인하세요.

```text
node bridge.mjs plan hermes example 09:00 Asia/Seoul
node bridge.mjs plan paseo example 09:00 Asia/Seoul codex
```

Hermes는 `--timezone`과 `--no-agent` 지원이 필요합니다. Paseo는 본인의 제공자로 `codex`를 바꾸세요. 별도 에이전트 비용이 발생할 수 있습니다. Mac은 `node bridge.mjs plan mac example 09:00`으로 launchd를 선택할 수도 있습니다. 외부 예약은 수신기를 꺼도 별도로 남습니다. [외부 예약과 해제 방법](README.md)

## 작업 추가와 안전 설정

사용자 홈 폴더의 `.aside-bridge/config.json`에서 `jobs`에 작업을 추가하고 수신기를 다시 시작하세요. 기존 계정과 경로는 유지하세요. 예를 들어 `jobs` 안에 `"news": "https://news.ycombinator.com 첫 기사 제목 3개를 알려줘. 게시하지 마."`를 추가하면 `/run news`를 사용할 수 있습니다.

- `allowAsk: true`로 설정하면 `/ask 오늘 서울 날씨를 알려줘`처럼 자유롭게 지시할 수 있습니다. Telegram 계정에 로그인된 브라우저의 작업 권한을 주는 셈입니다. `guard`는 읽기 전용이 아닙니다.
- `shareAnswers: true`이면 연결된 대화는 전체를 나눠서, 단발 작업은 최대 3,500자를 필터 없이 전송합니다. 봇 대화는 종단 간 암호화되지 않습니다. 두 옵션은 기본으로 꺼져 있고 완료 여부만 전송합니다.
- Telegram에서 `/model`로 모델 버튼 선택기(또는 `/model 키`, `/model 키 --reasoning 강도`, `/model reset`), `/reasoning`으로 추론 강도 버튼 선택기(`off`~`ultrabrowse`, `reset`)를 각각 독립적으로 바꿀 수 있습니다. 모델 목록은 `config.json`의 `models` 배열로 지정하고 `node bridge.mjs models`로 확인합니다. 이미 연결된 대화 세션은 `/unlink`나 `/new` 전까지 기존 설정을 유지합니다.
- `node bridge.mjs status` 또는 `/status`로 최근 기록을 확인합니다. `started`에서 멈췄다면 실제 Aside 작업이 끝났는지 먼저 확인한 뒤 `node bridge.mjs resolve 실행ID inspected`로 기록만 닫으세요. `delivery-unknown`이면 결과부터 확인하세요. 재전송하려고 원래 작업을 반복하지 마세요.
- Mac은 `bot.key`에 사용자 전용 권한으로 평문을 저장하고 Windows는 현재 사용자 DPAPI를 사용합니다. 설정 폴더를 공유하지 마세요. 삭제하려면 먼저 예약과 봇을 끄고 BotFather에서 토큰을 폐기한 뒤 로컬 상태와 설치 폴더를 정리하세요.

독립 오픈소스 도구입니다. Pro를 활성화하거나 기존 [요금제](https://aside.com/pricing)·[약관](https://aside.com/policy/terms)·모델 한도를 변경하지 않습니다. 모의 테스트와 실제 Telegram 전송은 다릅니다. Windows 명령 생성은 검사했지만 실제 Windows 기기에서 설치와 발송까지 검증하지는 않았습니다.
