const DAY = 86_400_000;
const weekdays = '일월화수목금토';

function checkTime(ms) {
  if (!Number.isSafeInteger(ms) || !Number.isFinite(new Date(ms).getTime())) {
    throw new RangeError('잘못된 epoch 밀리초입니다.');
  }
  return ms;
}

function formatter(zone) {
  if (typeof zone !== 'string' || !zone || /^[+-]/.test(zone)) throw new RangeError('IANA 시간대가 필요합니다.');
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone === 'local' ? undefined : zone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

// Represent wall-clock labels on a UTC calendar so adding a date never assumes a 24-hour local day.
function wall(fmt, ms) {
  const parts = {};
  for (const {type, value} of fmt.formatToParts(ms)) if (type !== 'literal') parts[type] = Number(value);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function midnight(fmt, ms) {
  return Math.floor(wall(fmt, ms) / DAY) * DAY;
}

// Round-trip both offsets around a transition. Gaps have no match; folds use the earlier instant.
function resolve(fmt, label) {
  let earliest = null;
  for (const sample of [label - DAY, label, label + DAY]) {
    const candidate = label - (wall(fmt, sample) - sample);
    if (wall(fmt, candidate) === label && (earliest === null || candidate < earliest)) earliest = candidate;
  }
  return earliest;
}

function clock(text) {
  const numeric = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (numeric) return (+numeric[1] * 60 + +numeric[2]) * 60_000;
  const korean = /^(오전|오후)\s*(0?[1-9]|1[0-2])시(?:\s*([0-5]?\d)분)?$/.exec(text);
  if (!korean) throw new RangeError('시각은 09:00 또는 오전 9시 형식으로 입력하세요.');
  const hour = +korean[2] % 12 + (korean[1] === '오후' ? 12 : 0);
  return (hour * 60 + Number(korean[3] ?? 0)) * 60_000;
}

function deadline(text, now, fmt) {
  const match = /^(오늘|내일|[1-9]\d{3}-\d{2}-\d{2}) (.+)$/.exec(text);
  if (!match) throw new RangeError('지원하지 않는 예약 규칙입니다.');
  const [, date, time] = match;
  let day;
  if (date === '오늘' || date === '내일') day = midnight(fmt, now) + (date === '내일' ? DAY : 0);
  else {
    day = Date.parse(date + 'T00:00:00Z');
    if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) throw new RangeError('잘못된 날짜입니다.');
  }
  const at = resolve(fmt, day + clock(time));
  if (at === null) throw new RangeError('해당 시간대에 존재하지 않는 시각입니다.');
  if (at <= now) throw new RangeError('미래 시각을 지정하세요.');
  return at;
}

function calendar(rule, ms, direction) {
  const fmt = formatter(rule.zone);
  const day = midnight(fmt, ms);
  for (let i = 0; i <= 14; i++) {
    const date = day + direction * i * DAY;
    if (rule.weekday != null && new Date(date).getUTCDay() !== rule.weekday) continue;
    const at = resolve(fmt, date + rule.timeOfDayMs);
    if (at !== null && (direction > 0 ? at > ms : at <= ms)) return at;
  }
  throw new RangeError('예약 회차를 계산할 수 없습니다.');
}

export function parseRule(text, nowMs, zone) {
  checkTime(nowMs);
  const fmt = formatter(zone);
  if (zone === 'local') zone = fmt.resolvedOptions().timeZone;
  if (typeof text !== 'string' || text.length > 100 || /[\r\n]/.test(text)) throw new RangeError('잘못된 예약 규칙입니다.');
  const input = text.trim().replace(/\s+/g, ' ');
  const every = /^(?:(.+)까지 )?([1-9]\d{0,8})분마다$/.exec(input);
  if (every) {
    const intervalMs = Number(every[2]) * 60_000;
    if (!every[1]) return {kind: 'recurring', zone, intervalMs, firstAt: checkTime(nowMs + intervalMs)};
    const expiresAt = deadline(every[1], nowMs, fmt);
    const maxRuns = Math.floor((expiresAt - nowMs) / intervalMs) + 1;
    return {kind: 'until', zone, intervalMs, firstAt: nowMs, expiresAt, maxRuns};
  }
  const repeat = /^(?:매일|매주 ([일월화수목금토])요일) (.+)$/.exec(input);
  if (repeat) {
    const rule = {kind: 'recurring', zone, timeOfDayMs: clock(repeat[2])};
    if (repeat[1]) rule.weekday = weekdays.indexOf(repeat[1]);
    return {...rule, firstAt: calendar(rule, nowMs, 1)};
  }
  return {kind: 'once', zone, firstAt: deadline(input, nowMs, fmt)};
}

function intervalAt(rule, ms, forward) {
  const {firstAt, intervalMs, expiresAt, maxRuns} = rule;
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) throw new RangeError('잘못된 반복 간격입니다.');
  let index = Math.floor((ms - firstAt) / intervalMs) + Number(forward);
  if (rule.kind === 'until') {
    checkTime(expiresAt);
    if (!Number.isSafeInteger(maxRuns) || maxRuns < 1 || expiresAt < firstAt) throw new RangeError('잘못된 종료 조건입니다.');
    const last = Math.min(maxRuns - 1, Math.floor((expiresAt - firstAt) / intervalMs));
    if (forward && index > last) return null;
    index = Math.min(index, last);
  }
  return checkTime(firstAt + Math.max(0, index) * intervalMs);
}

export function nextAfter(rule, afterMs) {
  checkTime(afterMs);
  const first = checkTime(rule.firstAt);
  if (rule.kind === 'until' || rule.intervalMs != null) return intervalAt(rule, afterMs, true);
  if (afterMs < first) return first;
  return rule.kind === 'once' ? null : calendar(rule, afterMs, 1);
}

export function latestDue(rule, nowMs) {
  checkTime(nowMs);
  const first = checkTime(rule.firstAt);
  if (nowMs < first) return null;
  if (rule.kind === 'until' || rule.intervalMs != null) return intervalAt(rule, nowMs, false);
  return rule.kind === 'once' ? first : calendar(rule, nowMs, -1);
}
