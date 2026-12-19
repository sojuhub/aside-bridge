# Aside Bridge

**Start a local Aside task from Telegram. Let Hermes or Paseo run it every morning.**

[한국어 설치 가이드](README.ko.md) · [Scheduling skill](SKILL.md) · [MIT](LICENSE)

Send `/run example` in a private chat. Your desktop opens Example Domain through the local Aside CLI and sends back a completion notice. If you enable answer sharing, you get the heading right in the chat.

```text
Telegram DM  ── /run example ───┐
                                ├─ bridge.mjs → local Aside CLI → private Telegram reply
Hermes OR Paseo ── daily job ───┘
```

No public server, incoming ports or npm dependencies. The listener uses Telegram long polling. Schedules live in your existing scheduler, not in Aside Routines. This is an independent integration, not an official Aside product, Pro subscription, or way to unlock restricted features. Your [CLI permissions](https://aside.com/developers), [plan limits](https://aside.com/pricing), [terms](https://aside.com/policy/terms) and model costs still apply.

## Quick start on macOS

You need Node.js 24+, Bash, a running Aside desktop with an authorized local CLI, and a **new dedicated Telegram bot**. Do not reuse a bot connected to another poller, webhook or channel. Only scheduling requires Hermes or Paseo.

1. In Aside, install the CLI under **Settings → Developers**. Run `aside account list` locally and identify the correct account/profile. Verify `aside --version` works. Keep this computer awake and online.
2. In Telegram open [@BotFather](https://t.me/BotFather), send `/newbot` and follow the prompts. Keep the token private.
3. Review the code, then run the following in your own terminal. Keep this checkout at a stable path.

```bash
git clone https://github.com/sojuhub/aside-bridge.git
cd aside-bridge
node --test bridge.test.mjs
bash setup.sh
```

4. Enter your local account (for example `u0`) and paste the token at the **hidden terminal prompt**. Open the private link printed by setup and press **Start** within three minutes. Whoever opens it first can pair. Never share the link. If interrupted before pairing, rerun setup.
5. Run:

```bash
node bridge.mjs doctor
node bridge.mjs bot
```

`doctor` checks the CLI binary and Telegram connection, not browser access. Send `/jobs`, then `/run example` to your bot. Confirm the task in Aside and the reply in Telegram. Leave the terminal running for incoming DMs. Ctrl+C stops listening, **not** registered schedules. The scheduled command can send notifications without the listener.

## Customize

Edit `~/.aside-bridge/config.json` locally. Keep the generated IDs, account and executable path. Replace only the fields below, then restart the listener. Each scheduled invocation reads the latest config.

```json
{
  "allowAsk": false,
  "shareAnswers": false,
  "jobs": {
    "example": "Visit https://example.com and return only the heading.",
    "news": "Read the three top headlines at https://news.ycombinator.com. Return titles and links only. Do not click or post."
  }
}
```

| Private command | Result |
| --- | --- |
| `/jobs` | Named tasks, not their prompts |
| `/run news` | Run your saved task once |
| `/status` | Latest local bridge record, not a live browser view |
| `/ask Read the title of example.com` | Free-form agent request, only if `allowAsk` is true |

Treat `allowAsk` as granting your Telegram account access to a signed-in agent. **Guard is not a read-only sandbox.** Enabling `shareAnswers` sends up to 3,500 characters of the agent's response to Telegram, without content filtering. Telegram bot chats are not end-to-end encrypted. Use public, low-risk tasks and a dedicated browser profile. Do not put secrets in prompts, logs or issues.

## Run daily at 09:00

Choose **one** scheduler on the same computer and OS account. First inspect existing schedules, including paused ones. These commands **print a plan**, not a registration. Review it, run the printed commands once in Bash, then verify the new ID, time zone and next run. Use a stable absolute checkout and Node path, and test from the scheduler's actual desktop environment.

### Hermes: script only

```bash
hermes cron list
node bridge.mjs plan hermes example 09:00 Asia/Seoul
```

The plan writes a non-overwriting shell wrapper in the selected Hermes scripts directory and uses `hermes cron create --no-agent --deliver local`. The bridge handles Telegram delivery. Use a current [Hermes](https://hermes-agent.nousresearch.com/docs/guides/cron-script-only) with `--timezone`, a running scheduler and enough script timeout for a five-minute CLI wait. The scheduler does not need an extra LLM; Aside may still use credits. If creation failed after the wrapper was written, inspect the list and file before retrying.

### Paseo: new agent

```bash
paseo schedule ls --all
node bridge.mjs plan paseo example 09:00 Asia/Seoul codex
```

Replace `codex` with your configured provider. [Paseo](https://paseo.sh/docs/schedules-cli) starts a new agent per run and may use an additional model. The agent must be able to run the local command. Check `paseo schedule inspect ID` and `paseo schedule logs ID`. If you already use a script scheduler, configure it to run `node bridge.mjs daily example Asia/Seoul` with absolute paths **instead**.

### Ask your agent to schedule it

Point your local agent at [SKILL.md](SKILL.md) in this checkout, or add the checkout as a skill in a compatible client. Example: *Use the aside-bridge skill. Preview a daily 09:00 Asia/Seoul Hermes schedule for example. Check for duplicates first.* The skill guides the agent; the Telegram listener itself has no schedule-admin command.

## Failure handling and removal

- Only direct messages from the paired numeric user and chat IDs are accepted. Forwarded, inline-bot and older-than-ten-minute requests do not launch work. One active CLI dispatch at a time. Busy tasks are not queued.
- SQLite records update IDs and one daily key per task per local calendar day. Repeating a manual command is a **new** request. The daily key uses the actual start date, not a missed trigger's date. Do not use this helper for multiple runs per day or backfills. No exactly-once guarantee for external actions.
- A timeout, crash or CLI error can leave `started` and block new work. Run `node bridge.mjs status`, inspect the original session in Aside and confirm it is no longer running. Only then use `node bridge.mjs resolve RUN_ID inspected`. This closes the record without replay. `delivery-unknown` means check Telegram and Aside, not rerun. `done` means CLI exit 0 and Telegram accepted a message, not that an external action succeeded.
- State is under `~/.aside-bridge` (700). `bot.key` is a plaintext token file (600), separate from settings. Local processes with your privileges can read it. Protect backups. If compromised, stop the bot and schedules and revoke the token via BotFather.
- To uninstall, remove the specific job in its scheduler, stop the listener, revoke the dedicated token, and remove the generated Hermes wrapper if used. After checking pending work, remove the local state directory and checkout. Never delete state to fix an uncertain run.

## Verification scope

`node --test bridge.test.mjs` uses a temporary home, fake CLI, mock Telegram and simulated Hermes launcher. No live bot or account is needed. The Paseo plan is syntax-tested, not executed. Real credentials, authorization prompts, model access and scheduled delivery must be checked on your machine. Native Windows, cross-host dispatch and automatic background installation are not included.
