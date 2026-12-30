# Mac 예약 v2 · 새 조회 작업부터 시작하기

Node.js 24 이상, 로그인한 Aside CLI와 **이미 페어링된 전용 Telegram 봇**을 사용한다. 처음이라면 [설치 안내](README.ko.md)를 먼저 따른다. 별도 Paseo·Hermes 서버는 필요 없다. 이 버전은 **사전에 등록한 조회 작업** 전용이다. 송금, 신청, 발송 등 외부 변경 작업에는 사용하지 않는다. CLI의 Guard와 읽기 지시는 OS 수준의 읽기 전용 격리가 아니다.

## 1. 실행 없이 먼저 확인하기

```sh
node --test *.test.mjs
node mac-agent.mjs preview | plutil -lint -- -
```

테스트는 임시 홈·가짜 CLI·모의 Telegram을 사용한다. 실제 페어링, 실행 권한 또는 수신 여부를 증명하지 않는다. 운영 중이라면 수신기를 안전하게 종료한 뒤 기존 `~/.aside-bridge`를 개인 폴더에 안전하게 백업한다. SQLite의 WAL도 함께 보존한다. 같은 봇을 다른 앱이나 컴퓨터가 수신 중이면 시작하지 않는다.

## 2. 작업 지정하기

신규 설치의 `example`은 이미 설정돼 있다. 기존 설치는 `~/.aside-bridge/config.json`의 기존 키를 유지하고 아래 **항목만 병합**한다. `jobs.example`은 example.com의 제목만 답하는 기존 예제다. 실제 서비스의 예약과 일시 정지된 작업까지 확인한 다음 브릿지만 담당할 새 작업에 `owner: bridge`를 지정한다. 이름이 다른 외부 예약은 자동 탐지하지 않는다. 변경 후에는 수신기를 재시작한다.

```json
{
  "timeZone": "America/Vancouver",
  "automation": {
    "example": {
      "mode": "read", "owner": "bridge", "alias": "예제 확인",
      "check": "answer", "expected": "Example Domain", "unmet": "Not ready",
      "graceMs": 7200000
    }
  }
}
```

`answer`는 앞뒤 공백을 제외한 조회 응답이 `expected`와 정확히 일치하는지만 확인한다. 은행 접수나 실제 거래 증명이 아니다. 조건부에는 미충족 응답 `unmet`도 지정한다. 다른 응답이면 결과 불명으로 보류한다. `check: receipt`는 별도 신뢰 가능한 조회 어댑터가 `directory` 절대 경로 아래 `<runId>.json`을 CLI 반환 전에 생성할 때만 쓴다. 형식은 `{"runId":"해당 회차 UUID","status":"verified"}` 또는 `unmet`이며 최대 4KB다. 브릿지가 증빙을 대신 만들지는 않는다.

## 3. 수신기 하나만 실행하기

먼저 `node bridge.mjs bot`으로 직접 실행하거나, 아래처럼 사용자 로그인 시 자동 시작을 등록한다. **둘 중 하나만** 사용한다. 등록은 `install`을 실행해야만 일어난다. 설치 폴더를 옮기거나 지우기 전에 `uninstall`한다.

```sh
node mac-agent.mjs preview
node mac-agent.mjs install
node mac-agent.mjs status
```

Mac이 로그인돼 있고 Aside를 사용할 수 있어야 한다. 절전 중 정시 실행을 보장하지 않는다. 복귀하면 최신 회차만 고려하며 기본 허용 지연은 2시간이다. 지나간 일회성 작업은 보류한다. 날짜는 지정 시간대 기준, 서머타임의 없는 시각은 반복 시 건너뛰고 중복 시각은 처음 한 번만 처리한다.

## 4. Telegram에서 예약하기

각 줄은 독립 예제다. 같은 이름은 하나만 활성화할 수 있다. `/jobs`로 이름을 확인하고 `예약` 또는 `/schedule`로 시작한다. 별칭은 설정에 등록된 표현만 지원한다.

```text
예약 내일 오전 9시에 예제 확인해줘
예약 example 매일 09:00
예약 example 매주 금요일 오후 3시
예약 example 30분마다
예약 example 오늘 18:00까지 10분마다
예약 목록
예약 전체
예약 기록 ID
예약 중지 ID
예약 변경 ID 매일 10:00
예약 재개 ID
예약 취소 ID
```

조건부는 즉시 첫 조회를 하고, 일치하면 종료한다. 미충족이면 지정한 간격으로 마감까지만 조회한다. `30분마다`처럼 끝이 없는 반복은 첫 간격이 지난 뒤 시작한다. 변경은 새 ID를 발급하며 이전 기록을 남긴다. 일시정지 상태는 변경 후에도 유지한다. `예약 전체`에는 종료 내역이 포함된다. 긴 목록은 로컬 CLI로 확인한다.

```sh
node bridge.mjs auto add example '내일 오전 9시'
node bridge.mjs auto list
node bridge.mjs auto all
node bridge.mjs auto history ID
node bridge.mjs auto edit ID '매일 10:00'
node bridge.mjs auto pause ID
node bridge.mjs auto resume ID
node bridge.mjs auto cancel ID
```

## 5. 실행과 보고가 어긋날 때

- `verified`는 지정한 검증 규칙 통과, `sent`는 Telegram 전달 영수증 확인이다. 알림은 상태와 ID만 보낸다. Telegram에서 만든 예약은 검증된 원래 토픽에, CLI는 설정된 보고 토픽에 고정한다. 토픽 연결이 바뀌면 다른 방에 보내지 않는다. Telegram에서 삭제된 토픽은 발송 시점에야 발견될 수 있다.
- `unknown`은 성공도 실패도 아니다. 원래 Aside 세션과 결과를 확인한다. 같은 계정의 후속 자동화가 보류될 수 있다. `node bridge.mjs status`에 미해결 `started`가 있다면 실제 종료를 대조한 뒤에만 `node bridge.mjs resolve 실행ID inspected`로 잠금을 정리한다. 실행 ID와 예약 ID는 다르다. 보류 건은 확인 후 취소하며, 자동 재개하지 않는다.
- 응답 없는 알림은 자동 재전송하지 않는다. Telegram이 명확하게 거절한 경우에만 알림 자체를 제한적으로 재시도한다. 예약 명령을 다시 내려 작업을 반복하지 않는다.
- 문제 발생 시 `node mac-agent.mjs uninstall`로 소유권이 확인된 자동 시작만 해제한다. 직접 실행했다면 Ctrl+C로 멈춘다. DB·로그를 유지하고 미확인 회차를 대조한 뒤 이전 버전으로 복귀한다. 과거 DB 복원만으로 같은 작업을 다시 실행하지 않는다. 기존 외부 예약은 계속 원래 담당 도구에서 관리한다.
