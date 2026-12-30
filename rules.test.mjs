import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRule, nextAfter, latestDue } from './rules.mjs';

const ms = Date.parse;
const now = ms('2026-12-31T08:00Z'); // Seoul 17:00
const parse = (text, at = now, zone = 'Asia/Seoul') => JSON.parse(JSON.stringify(parseRule(text, at, zone)));

test('one-off dates use the local calendar and survive JSON storage', () => {
  for (const [text, iso] of [
    ['내일 오전 9시', '2027-01-01T00:00Z'], ['오늘 18:00', '2026-12-31T09:00Z'],
    ['2027-01-05 09:00', '2027-01-05T00:00Z'], ['내일 오전 12시', '2026-12-31T15:00Z'],
    ['내일 오후 12시 05분', '2027-01-01T03:05Z'], ['2028-02-29 00:00', '2028-02-28T15:00Z'],
  ]) {
    const rule = parse(text), at = ms(iso);
    assert.equal(rule.zone, 'Asia/Seoul');
    assert.equal(rule.kind, 'once');
    assert.equal(rule.firstAt, at);
    assert.equal(nextAfter(rule, at - 1), at);
    assert.equal(nextAfter(rule, at), null);
    assert.equal(latestDue(rule, at - 1), null);
    assert.equal(latestDue(rule, at + 1), at);
  }
});

test('daily and weekly skip missed runs and never backfill before firstAt', () => {
  for (const [text, first, second, due] of [
    ['매일 09:00', '2027-01-01T00:00Z', '2027-01-02T00:00Z', '2027-01-17T00:00Z'],
    ['매주 금요일 오후 3시', '2027-01-01T06:00Z', '2027-01-08T06:00Z', '2027-01-15T06:00Z'],
  ]) {
    const r = parse(text);
    assert.equal(r.kind, 'recurring');
    assert.equal(nextAfter(r, now), ms(first));
    assert.equal(latestDue(r, now), null);
    assert.equal(latestDue(r, ms(first)), ms(first));
    assert.equal(nextAfter(r, ms(first)), ms(second));
    assert.equal(latestDue(r, ms('2027-01-17T01:00Z')), ms(due));
  }
});

test('midnight follows local date, not UTC date', () => {
  const r = parse('매일 00:00', ms('2027-01-01T07:59Z'), 'America/Los_Angeles');
  assert.equal(r.firstAt, ms('2027-01-01T08:00Z'));
  assert.equal(nextAfter(r, r.firstAt), ms('2027-01-02T08:00Z'));
  assert.equal(latestDue(r, ms('2027-01-03T07:59Z')), ms('2027-01-02T08:00Z'));
});

test('spring gap skips a calendar run and rejects a nonexistent one-off', () => {
  const start = ms('2025-03-08T00:00Z'), zone = 'America/New_York';
  const r = parse('매일 02:30', start, zone);
  assert.equal(r.firstAt, ms('2025-03-08T07:30Z'));
  assert.equal(nextAfter(r, r.firstAt), ms('2025-03-10T06:30Z'));
  assert.equal(latestDue(r, ms('2025-03-10T06:29Z')), r.firstAt);
  assert.throws(() => parse('2025-03-09 02:30', start, zone), RangeError);
  const weekly = parse('매주 일요일 오전 2시 30분', ms('2025-03-02T00:00Z'), zone);
  assert.equal(nextAfter(weekly, weekly.firstAt), ms('2025-03-16T06:30Z'));
});

test('fall fold runs once, at the earlier instant', () => {
  const r = parse('매일 01:30', ms('2025-11-02T00:00Z'), 'America/New_York');
  assert.equal(r.firstAt, ms('2025-11-02T05:30Z'));
  assert.equal(nextAfter(r, r.firstAt), ms('2025-11-03T06:30Z'));
  assert.equal(latestDue(r, ms('2025-11-02T06:30Z')), r.firstAt);
});

test('elapsed intervals start after one interval and do not drift', () => {
  const r = parse('30분마다', ms('2025-03-09T06:45:00.123Z'), 'America/New_York');
  assert.equal(r.firstAt, ms('2025-03-09T07:15:00.123Z'));
  assert.equal(nextAfter(r, 0), r.firstAt);
  assert.equal(latestDue(r, r.firstAt - 1), null);
  assert.equal(nextAfter(r, r.firstAt), ms('2025-03-09T07:45:00.123Z'));
  assert.equal(latestDue(r, ms('2027-01-01T00:15Z')), ms('2026-12-31T23:45:00.123Z'));
});

test('until starts immediately and respects both inclusive expiration and run count', () => {
  const r = parse('오늘 18:00까지 10분마다');
  const end = ms('2026-12-31T09:00Z');
  assert.equal(r.kind, 'until');
  assert.equal(r.firstAt, now);
  assert.equal(r.expiresAt, end);
  assert.equal(r.maxRuns, 7);
  assert.equal(nextAfter(r, now - 1), now);
  assert.equal(latestDue(r, now), now);
  assert.equal(nextAfter(r, end - 1), end);
  assert.equal(nextAfter(r, end), null);
  assert.equal(latestDue(r, end + 1), end);
  assert.equal(nextAfter({...r, maxRuns: 1}, now), null);
  assert.equal(latestDue({...r, expiresAt: end - 1}, end), ms('2026-12-31T08:50Z'));
  for (const key of ['maxRuns', 'expiresAt']) assert.throws(() => nextAfter({...r, [key]: undefined}, now), RangeError);
});

test('reject invalid dates, past times, ambiguous extra text and invalid zones', () => {
  for (const text of ['오늘 17:00', '오늘 09:00', '2027-02-29 09:00', '2027-13-01 09:00', '매일 24:00',
    '내일 오전 0시', '내일 오후 13시', '매일 09:60', '매주 월 09:00', '0분마다', '-1분마다',
    '오늘 16:00까지 1분마다', '매일 09:00 작업', '내일\n09:00', '', null]) {
    assert.throws(() => parse(text), RangeError, String(text));
  }
  assert.throws(() => parse('30분마다', now, 'Mars/Base'), RangeError);
  assert.throws(() => parse('30분마다', NaN), RangeError);
  assert.equal(parse('30분마다', now, 'local').zone, new Intl.DateTimeFormat().resolvedOptions().timeZone);
});
