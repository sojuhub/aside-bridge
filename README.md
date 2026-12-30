# Aside Bridge

**Mac v2:** [Standalone scheduling guide (Korean)](MAC-SCHEDULES.md). Use `node bridge.mjs auto help` for new allowlisted read jobs. One optional `node mac-agent.mjs install` starts the listener at login. No automatic migration. The older daily commands below remain for compatibility.

Run a local Aside task from a private Telegram bot on **Windows or Mac**. Separate conversations, scheduled reports and problems into three topics. No extra scheduler required.

[한국어 안내](README.ko.md) · [Installation skill](SKILL.md) · [MIT](LICENSE)

## Paste this into Aside

> https://github.com/sojuhub/aside-bridge — Install this for me. Use the repository's SKILL.md, check my computer, and guide me through a new private Telegram bot, topic setup and a test.

This is an instruction for an agent with local tools, not a magic install link. If the agent cannot access the desktop, use the wizard below. The bot belongs to you, not a central server. **Never paste a token or pairing link into an AI chat.**

| Private topic | What arrives there |
| --- | --- |
| Direct tasks | `/run example` and optional `/ask` replies. A request inside a connected topic gets its reply there. |
| Scheduled reports | Daily results from the built-in clock, Hermes, Paseo or launchd. |
| Action needed | Execution errors when Telegram is reachable. Check local status for network or delivery failures. |

No npm packages, incoming ports or shared manager bot. This is an independent integration with the [local CLI](https://aside.com/developers). It does not unlock Pro, change entitlements or remove [usage limits](https://aside.com/pricing). [Terms](https://aside.com/policy/terms) and model costs apply.

## Manual setup

1. Use a [supported desktop](https://docs.aside.com/help/get-started): macOS 15+, Windows 10 22H2+ or Windows 11. Do not run on a Linux server or in WSL. Install [Node.js 24 LTS](https://nodejs.org/en/download) if needed (22.13+ with SQLite also works). In Aside, install the CLI via **Settings → Developers**. Reopen Terminal or PowerShell. Check `aside account list` locally.
2. Choose **Code → Download ZIP**, extract to a stable folder and open a terminal there. Alternatively `git clone https://github.com/sojuhub/aside-bridge.git` then `cd aside-bridge`. Review the source. Run:

```text
node install.mjs --check
node --test *.test.mjs
node install.mjs
```

Windows: double-click `setup.cmd` to launch the wizard instead. Mac: `bash setup.sh`. The check does not pair a bot or install anything. If already paired, the wizard reuses the configuration.

3. Follow the wizard to [@BotFather](https://t.me/BotFather). Send `/newbot`, choose the name and available username. Use a **new dedicated bot**, never a bot used by other pollers, webhooks or Channels. Enter the token only at the local hidden prompt. Open the private link and press **Start** within three minutes. Whoever opens it first can pair. Keep it private.
4. Accept private topic setup. The wizard enables topics, creates three threads, sends a test notice in each and checks the chat and thread returned by Telegram. No group is needed. If Telegram requires it, enable private topics for this bot in BotFather and run `node bridge.mjs topics setup` again. To opt out on a fresh install, choose **n** for a flat DM.
5. Optionally run the public example (model credits may apply). Start the listener. Send `/jobs` in the private chat. If you skipped the test, send `/run example`. Confirm the Example Domain heading in Aside and a completion notice in Telegram. `node bridge.mjs doctor` checks CLI availability and Telegram connectivity, **not** browser login.

Restart with `node bridge.mjs bot`. Keep exactly one listener running. Ctrl+C stops DMs and built-in schedules, not external schedules. The machine needs to stay awake, online and signed in with Aside open. No automatic startup service is installed.

## Topic checks and recovery

- `node bridge.mjs topics list` shows locally recorded IDs and receipt status. `node bridge.mjs topics test` sends a fresh notice to each connected thread. `node bridge.mjs topics setup` resumes setup without recreating verified threads.
- If creation timed out, check the private bot chat before doing anything else. Find the existing topic or create the missing one manually after confirming it is absent. A Telegram link `https://t.me/BOT_NAME/123` identifies thread `123`. Run `node bridge.mjs topics bind tasks 123` using the actual ID and role (`tasks`, `reports` or `alerts`). It sends a test and checks the receipt. Resume `topics setup`. Never paste the private pairing URL into a command. Partially configured routes do not fall back to another chat.
- By default each request starts a new session. Conversation mode below is optional. Only the paired owner in the private chat can submit commands.

## Continue the same conversation on two screens

**Opt in, not a migration.** Stop the old listener, update the existing checkout, run `node install.mjs --check` and `node --test *.test.mjs`, then rerun `node install.mjs` in a private terminal. Keep the same bot, account, state folder and schedules. Accept conversation mode only for a dedicated private bot. It enables `continuity` and `allowAsk`: ordinary text can instruct a signed-in browser. `shareAnswers` (full replies) and `syncTitles` (shortened topic names) are separate choices. Both can disclose sensitive content. No titles or replies are exported from unrelated sessions.

1. Start **one** listener. Type a harmless request in **Direct tasks**. `/session` gives the Aside ID. Open that session on the desktop and continue there. A new final answer returns to the linked topic, or a completion notice if sharing is off. Return to Telegram and type another message to resume. No history import or extra summarization model.
2. Send `/new` in a conversation to create another verified topic. If creation is uncertain, inspect `node bridge.mjs topics list` and use `topics bind chat-N THREAD_ID` with the reported role. Do not repeat creation blindly.
3. Starting on desktop? Choose an empty verified conversation, stop the listener and run `node bridge.mjs link SESSION_ID THREAD_ID` locally, then restart. Use `aside session list --json` privately to identify the session. Only idle, saved, non-private user sessions with `guard` or `ask` qualify. Existing permissions are not changed. `/unlink` disconnects an idle link without deleting either side. Disable `continuity` to stop syncing. `/run` and scheduled jobs stay independent.

One bridge run at a time. A busy session is not steered or queued. Wait or use Aside. The CLI exposes the **latest** answer, not a stream of every turn: repeated identical replies and intermediate results between polls may not appear. Keep sessions visible in the CLI list. A running session ID is persisted to check completion after restart; an unknown submission is not replayed. Check `/status` and inspect locally before resolving a stuck run. Changing account or bot requires a separate state directory; never repurpose another account's state.

### Voice notes without a transcription server

The installer checks installed offline languages and Ogg decoding. macOS 26 with Swift and installed SpeechTranscriber assets can use Apple Speech and system `afconvert`. Windows uses installed System.Speech dictation recognizers via Windows PowerShell. If the system cannot decode Ogg, install FFmpeg separately. An existing `whisper-cli` and local model file are optional alternatives. No model download, microphone capture, hosted transcription or background installation. If no suitable engine is available, keep using text. Re-run setup after installing missing tools. Remove `voice` from config and restart to disable.

Send a Telegram voice note (up to 5 minutes, 12 MiB). Check the preview, then send `/confirm` in that topic within two minutes. `/cancel` discards it; typing corrected text submits that text instead. Only the latest preview is kept in memory per topic. A restart clears it. Previews over 3,000 characters are rejected. Audio is decoded in a temporary directory removed after processing. **Telegram still carries the note and preview** even with answer sharing off. Don't dictate secrets. No audio is sent to a separate speech service.

## Customize

Edit `~/.aside-bridge/config.json` locally. Keep the generated IDs, account and executable path. Replace only the fields below, then restart the listener. The listener reloads task definitions on restart.

```json
{
  "allowAsk": false,
  "shareAnswers": false,
  "models": [
    { "key": "normal", "label": "Normal", "model": "aside/normal" },
    { "key": "instant", "label": "Instant", "model": "aside/instant", "effort": "low" }
  ],
  "jobs": {
    "example": "Visit https://example.com and return only the heading.",
    "news": "Read the three top headlines at https://news.ycombinator.com. Return titles and links only. Do not click or post."
  }
}
```

| Private command | Result |
| --- | --- |
| `/schedules` | Built-in schedule list only |
| `/jobs` | Named tasks, not their prompts |
| `/run news` | Run your saved task once |
| `/model` | Open the inline model picker for this chat/topic (`/model <key>`, `/model <key> --reasoning <level>`, or `/model reset`) |
| `/reasoning` | Open the inline reasoning effort picker (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultrabrowse`, or `reset`) |
| `/status` | Latest local bridge record, not a live browser view |
| `/ask Read the title of example.com` | Free-form agent request, only if `allowAsk` is true |

Treat `allowAsk` as granting your Telegram account access to a signed-in agent. **Guard is not a read-only sandbox.** Enabling `shareAnswers` sends full linked replies in chunks and up to 3,500 characters for standalone jobs to Telegram, without content filtering. Telegram bot chats are not end-to-end encrypted. Use public, low-risk tasks and a dedicated browser profile. Do not put secrets in prompts, logs or issues.

## Run daily at 09:00

Check existing and paused jobs first. Use one scheduler per task. For legacy daily jobs use an existing working system timer, Paseo, Hermes or OS scheduler first. Otherwise check Codex Automations, then use the built-in clock. Never register an Aside Routine. `node bridge.mjs plan systemd example 09:00 UTC` and `plan codex example 09:00 UTC` print handoff instructions only. A remote timer needs an existing authorized route to the paired desktop; do not move the bot or credentials. Detection checks commands, not service health.

### Built in: Windows and macOS

In a second terminal in this folder, with the listener running:

```text
node bridge.mjs schedule add example 09:00 local
node bridge.mjs schedule list
```

This registers a real daily job. Use an IANA zone such as Asia/Seoul instead of local for a fixed clock. Remove it with `node bridge.mjs schedule remove example`. One time per task. Changes take effect on the next polling cycle. Missed runs are not backfilled after ten minutes or into another day. A busy listener can delay or miss a trigger. Do not add the same job externally.

### Optional external schedulers

The `plan` commands below only **print** commands. Review and run one printed block in Bash on Mac or PowerShell on Windows. Verify the ID, next run and result separately. Keep stable file paths. Only local schedulers sharing this user's desktop and home directory are supported.

### macOS only: launchd

Run `node bridge.mjs schedulers` for available options. On a Mac, preview the built-in launchd option:

```bash
node bridge.mjs plan mac example 09:00
```

The printed block is a **preview**. If you choose it, review and execute the entire block in Bash. This creates one user LaunchAgent, not a system service. No sudo. It uses the Mac's current clock, including timezone changes. For a fixed timezone use Hermes or Paseo. Stay logged in, keep Aside open, and verify the first delivery. Sleep may delay a run. The agent does not start the chat listener. Check registration with `launchctl print "gui/$(id -u)/local.aside-bridge.example"`. If bootstrap fails, check your login session and the generated plist before retrying. Do not register a second schedule.

To remove **only this example**, first verify the label and path, then run:

```bash
file="$HOME/Library/LaunchAgents/local.aside-bridge.example.plist"
launchctl bootout "gui/$(id -u)" "$file" && rm -i "$file"
```

### Hermes: script only

```bash
hermes cron list
node bridge.mjs plan hermes example 09:00 Asia/Seoul
```

The plan writes a non-overwriting wrapper (Bash on Mac, Python on Windows) in the selected Hermes scripts directory and uses `hermes cron create --no-agent --deliver local`. The bridge handles Telegram delivery. Use a current [Hermes](https://hermes-agent.nousresearch.com/docs/guides/cron-script-only) with `--timezone`, a running scheduler and enough script timeout for a five-minute CLI wait. The scheduler does not need an extra LLM; Aside may still use credits. If creation failed after the wrapper was written, inspect the list and file before retrying.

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
- State is under `~/.aside-bridge` (Windows: `%USERPROFILE%\.aside-bridge`). Mac uses a private directory (700) and plaintext `bot.key` (600); Windows uses current-user DPAPI via Windows PowerShell. Local processes with your privileges can read it. Protect backups. If compromised, stop the bot and schedules and revoke the token via BotFather.
- To uninstall, remove the specific job in its scheduler, stop the listener, revoke the dedicated token, and remove the generated Hermes wrapper if used. After checking pending work, remove the local state directory and checkout. Never delete state to fix an uncertain run.

## Verification scope

`node --test *.test.mjs` uses a temporary home, fake CLI, mock Telegram and simulated Hermes launcher. No live bot or account is needed. The Paseo plan is syntax-tested. On Mac, the LaunchAgent plist is validated with plutil and registration is simulated. Real credentials, authorization prompts, model access and scheduled delivery must be checked on your machine. Windows paths and command generation are covered by offline tests; native Windows and live bot delivery are not certified.
