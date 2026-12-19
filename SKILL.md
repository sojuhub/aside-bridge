---
name: "aside-bridge"
description: "Plan or manage local Aside Bridge tasks with Hermes cron or Paseo schedules. Use for explicit scheduling requests, including 텔레그램 작업 예약, 변경, 중지, 조회."
---

# Aside Bridge schedules

1. Distinguish a question, an immediate run and explicit permission to schedule. Read `README.md` in the installed checkout. Locate the user's existing checkout, task name, timezone and scheduler on the same desktop. Never read or print `bot.key`, pairing links, raw config, or browser secrets. Do not start another bot. For installation ask the user to run `bash setup.sh` locally, not to paste a token in chat.
2. Check for existing or paused matches with `hermes cron list` and `paseo schedule ls --all` where installed; check existing native schedules through available supported controls. Preserve the owner and ID. Never create an Aside Routine as a fallback. If ownership is uncertain, stop before writing.
3. For a new once-daily named task use the requested scheduler. If both are available prefer Hermes script-only unless the user wants a Paseo agent. Confirm local account, machine availability, cost, allowed actions and delivery. A request to schedule a report is not approval to send mail or modify accounts. Do not invent an unsupported task or a provider.
4. Preview with `node bridge.mjs plan hermes example 09:00 Asia/Seoul` or `node bridge.mjs plan paseo example 09:00 Asia/Seoul codex`, substituting validated values as separate arguments. Inspect the generated commands; never pipe unreviewed output to a shell. Only after authorization, run the selected commands once. Do not register both. The daily key is per task and local date, not per trigger. Other cadences are outside this helper.
5. Verify the job ID, timezone, next occurrence and enabled state in the owner's CLI. For changes use that owner's supported controls and recheck. Do not re-create after an ambiguous response. For tests use a harmless named task with permission. Report registration, actual CLI result and Telegram receipt separately. If the run is unresolved, inspect the local Aside session before manual resolution. Never resolve or rerun automatically.
