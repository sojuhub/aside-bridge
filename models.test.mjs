import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalog, modelFlags, resolveModel, pickerMessage } from './models.mjs';
import { aside, handle, ledger, sender } from './bridge.mjs';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-model-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixture(t, path = ':memory:', extraCfg = {}) {
  const db = ledger(path);
  t.after(() => db.close());
  const cfg = {
    owner: 42,
    bot: 123,
    account: 'u0',
    jobs: { example: 'Read the heading' },
    syncAsideModels: false,
    models: [
      { key: 'fast', label: 'Fast', model: 'aside/instant', effort: 'low' },
      { key: 'deep', label: 'Deep', model: 'aside/normal', effort: 'high' },
      'custom/pro-model'
    ],
    ...extraCfg
  };
  const runs = [], sent = [], apiCalls = [], cliCalls = [];
  const api = async (method, body) => {
    apiCalls.push({ method, body });
    if (method === 'sendMessage') return { message_id: 77, chat: { id: cfg.owner }, message_thread_id: body.message_thread_id };
    return true;
  };
  return {
    cfg, db, runs, sent, apiCalls, cliCalls, api,
    execute: async (_, prompt, selection) => { runs.push({ prompt, selection }); return 'ok'; },
    send: async (text, route, fold, extra) => { sent.push({ text, route, fold, extra }); return { message_id: 50 }; },
    cli: async (_, args) => {
      cliCalls.push(args);
      if (args[0] === 'session' && args[1] === 'inspect') {
        return { session: { id: args[2], status: 'idle', trigger: { type: 'user' }, permissionMode: 'guard', updatedAt: 1 }, answer: 'done' };
      }
      const sid = args[0] === 'session' ? args[2] : 'ses_model_1';
      return { session: { id: sid, status: 'idle', trigger: { type: 'user' }, permissionMode: 'guard', updatedAt: 2 }, answer: 'done' };
    }
  };
}

function dm(text, opts = {}, updateId = 10) {
  return { update_id: updateId, message: { from: { id: 42 }, chat: { type: 'private', id: 42 }, date: Math.floor(Date.now() / 1000), text, ...opts } };
}

function cb(data, opts = {}, updateId = 20) {
  const { from, chat, message_thread_id, message_id = 50, id = 'cb1' } = opts;
  return {
    update_id: updateId,
    callback_query: {
      id,
      from: from || { id: 42, is_bot: false },
      data,
      message: {
        message_id,
        chat: chat || { type: 'private', id: 42 },
        ...(message_thread_id ? { message_thread_id } : {})
      }
    }
  };
}

test('catalog validates allowlist entries and modelFlags emits safe CLI args', () => {
  const list = catalog({
    syncAsideModels: false,
    models: [
      'aside/normal',
      { key: 'fast', model: 'aside/instant', effort: 'medium', label: 'Quick' },
      { key: 'default', model: 'aside/normal' },
      { key: 'dup', model: 'custom/other' },
      { key: 'dup', model: 'aside/instant' },
      { model: '--evil-flag' },
      { model: 'bad model with spaces' },
      { model: 'aside/normal', effort: 'turbo' },
      null,
      123
    ]
  });
  assert.deepEqual(list.map(x => [x.key, x.model, x.effort, x.label]), [
    ['normal', 'aside/normal', null, 'aside/normal'],
    ['fast', 'aside/instant', 'medium', 'Quick'],
    ['dup', 'custom/other', null, 'custom/other']
  ]);
  assert.deepEqual(modelFlags({ model: 'aside/instant', effort: 'medium' }), ['--model', 'aside/instant', '--effort', 'medium']);
  assert.deepEqual(modelFlags({ model: null, effort: 'none' }), ['--effort', 'off']);
  assert.deepEqual(modelFlags({ model: null, effort: null }), []);
  assert.deepEqual(modelFlags({ model: '--bad', effort: 'nope' }), []);
});

test('/model sends inline keyboard picker and callback_query updates selection and message', async t => {
  const c = fixture(t);
  await handle(c, dm('/model'));
  assert.equal(c.sent.length, 1);
  assert.match(c.sent[0].text, /Model: Aside default/);
  const buttons = c.sent[0].extra.reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some(b => b.callback_data === 'model:fast' && b.text === 'Fast'));
  assert.ok(buttons.some(b => b.callback_data === 'model:default' && b.text === '✓ Aside default'));

  await handle(c, cb('model:fast'));
  assert.equal(resolveModel(c.cfg, c.db, 0).key, 'fast');
  const edit = c.apiCalls.find(x => x.method === 'editMessageText');
  const ack = c.apiCalls.find(x => x.method === 'answerCallbackQuery');
  assert.ok(edit && ack);
  assert.match(edit.body.text, /Model: Fast \(aside\/instant\)/);
  assert.match(edit.body.text, /Reasoning: Low \(model\)/);
  assert.ok(edit.body.reply_markup.inline_keyboard.flat().some(b => b.callback_data === 'model:fast' && b.text === '✓ Fast'));
  assert.equal(ack.body.text, 'Model: Fast');

  await handle(c, dm('/run example', {}, 12));
  assert.equal(c.runs.length, 1);
  assert.equal(c.runs[0].selection.model, 'aside/instant');
  assert.equal(c.runs[0].selection.effort, 'low');
});

test('/reasoning picker works independently of /model and supports Hermes aliases and --reasoning', async t => {
  const c = fixture(t, ':memory:', { models: [] });
  // Works even with no custom models configured
  await handle(c, dm('/reasoning'));
  assert.equal(c.sent.length, 1);
  const rBtns = c.sent[0].extra.reply_markup.inline_keyboard.flat();
  assert.ok(rBtns.some(b => b.callback_data === 'reasoning:xhigh' && b.text === 'XHigh'));
  assert.ok(rBtns.some(b => b.callback_data === 'reasoning:ultrabrowse' && b.text === 'Ultrabrowse'));
  assert.ok(rBtns.some(b => b.callback_data === 'reasoning:reset' && b.text === '✓ Reset (default)'));

  await handle(c, cb('reasoning:xhigh'));
  assert.equal(resolveModel(c.cfg, c.db, 0).effort, 'xhigh');
  assert.equal(resolveModel(c.cfg, c.db, 0).model, null);
  const edit = c.apiCalls.find(x => x.method === 'editMessageText');
  assert.match(edit.body.text, /Reasoning: XHigh \(topic override\)/);
  assert.ok(edit.body.reply_markup.inline_keyboard.flat().some(b => b.callback_data === 'reasoning:xhigh' && b.text === '✓ XHigh'));

  // Hermes alias 'none' maps to 'off'
  assert.match(await handle(c, dm('/reasoning none', {}, 15)), /Reasoning set to off/);
  assert.equal(resolveModel(c.cfg, c.db, 0).effort, 'off');

  // Independence with configured models
  const c2 = fixture(t);
  await handle(c2, dm('/model fast', {}, 1)); // preset effort: low
  assert.equal(resolveModel(c2.cfg, c2.db, 0).effort, 'low');
  await handle(c2, dm('/reasoning max', {}, 2)); // explicit topic override
  assert.equal(resolveModel(c2.cfg, c2.db, 0).effort, 'max');
  assert.equal(resolveModel(c2.cfg, c2.db, 0).model, 'aside/instant');

  // Switching /model keeps explicit /reasoning override
  await handle(c2, dm('/model deep', {}, 3));
  assert.equal(resolveModel(c2.cfg, c2.db, 0).model, 'aside/normal');
  assert.equal(resolveModel(c2.cfg, c2.db, 0).effort, 'max');

  // /reasoning reset returns to selected model's preset effort (deep -> high)
  await handle(c2, dm('/reasoning reset', {}, 4));
  assert.equal(resolveModel(c2.cfg, c2.db, 0).model, 'aside/normal');
  assert.equal(resolveModel(c2.cfg, c2.db, 0).effort, 'high');

  // /model <key> --reasoning <level> sets both at once
  assert.match(await handle(c2, dm('/model fast --reasoning ultrabrowse', {}, 5)), /Model set to Fast \(reasoning: ultrabrowse\)/);
  assert.equal(resolveModel(c2.cfg, c2.db, 0).model, 'aside/instant');
  assert.equal(resolveModel(c2.cfg, c2.db, 0).effort, 'ultrabrowse');

  // /model reset preserves explicit /reasoning override
  await handle(c2, dm('/model reset', {}, 6));
  assert.equal(resolveModel(c2.cfg, c2.db, 0).model, null);
  assert.equal(resolveModel(c2.cfg, c2.db, 0).effort, 'ultrabrowse');
});

test('unauthorized callback_query is ignored and never changes model or reasoning', async t => {
  const c = fixture(t);
  c.db.bind(c.cfg, 'tasks', 100, true);
  for (const bad of [
    cb('model:fast', { from: { id: 99, is_bot: false } }),
    cb('model:fast', { from: { id: 42, is_bot: true } }),
    cb('model:fast', { chat: { type: 'group', id: 42 } }),
    cb('model:fast', { chat: { type: 'private', id: 99 } }),
    cb('model:fast', { message_thread_id: 999 }),
    cb('reasoning:high', { from: { id: 99, is_bot: false } }),
    cb('reasoning:high', { message_thread_id: 999 }),
    cb('other:fast')
  ]) {
    await handle(c, bad);
  }
  assert.equal(resolveModel(c.cfg, c.db, 0).key, 'default');
  assert.equal(resolveModel(c.cfg, c.db, 0).effort, null);
  assert.equal(resolveModel(c.cfg, c.db, 100).key, 'default');
  assert.equal(c.apiCalls.length, 0);
});

test('per-topic models and reasoning stay isolated, persist across restart, and fall back if retired', async t => {
  const path = join(temp(t), 'state.db');
  const c = fixture(t, path);
  c.db.bind(c.cfg, 'tasks', 10, true);
  c.db.bind(c.cfg, 'chat-2', 20, true);

  assert.match(await handle(c, dm('/model fast', { message_thread_id: 10 }, 1)), /Model set to Fast/);
  assert.match(await handle(c, dm('/reasoning xhigh', { message_thread_id: 10 }, 2)), /Reasoning set to xhigh/);
  assert.match(await handle(c, dm('/model deep', { message_thread_id: 20 }, 3)), /Model set to Deep/);
  assert.match(await handle(c, dm('/model unknown', { message_thread_id: 10 }, 4)), /Unknown model/);

  const reopened = fixture(t, path);
  assert.equal(resolveModel(reopened.cfg, reopened.db, 10).model, 'aside/instant');
  assert.equal(resolveModel(reopened.cfg, reopened.db, 10).effort, 'xhigh');
  assert.equal(resolveModel(reopened.cfg, reopened.db, 20).model, 'aside/normal');
  assert.equal(resolveModel(reopened.cfg, reopened.db, 20).effort, 'high');
  assert.equal(resolveModel(reopened.cfg, reopened.db, 0).model, null);

  // Retired model falls back cleanly to default while keeping valid reasoning
  const retiredCfg = { ...reopened.cfg, models: [{ key: 'deep', label: 'Deep', model: 'aside/normal', effort: 'high' }] };
  assert.equal(resolveModel(retiredCfg, reopened.db, 10).key, 'default');
  assert.equal(resolveModel(retiredCfg, reopened.db, 10).effort, 'xhigh');

  // Reset to default
  assert.match(await handle(reopened, dm('/model default', { message_thread_id: 20 }, 5)), /Model set to Aside default/);
  assert.equal(resolveModel(reopened.cfg, reopened.db, 20).key, 'default');
});

test('continuity passes --model/--effort on new exec only, not on session resume', async t => {
  const c = fixture(t, ':memory:', { continuity: true, allowAsk: true, shareAnswers: true });
  c.db.bind(c.cfg, 'tasks', 10, true);
  await handle(c, dm('/model deep', { message_thread_id: 10 }, 1));
  await handle(c, dm('/reasoning ultrabrowse', { message_thread_id: 10 }, 2));
  await handle(c, dm('first turn', { message_thread_id: 10 }, 3));
  assert.equal(c.cliCalls.length, 1);
  assert.ok(c.cliCalls[0].includes('--model') && c.cliCalls[0].includes('aside/normal'));
  assert.ok(c.cliCalls[0].includes('--effort') && c.cliCalls[0].includes('ultrabrowse'));

  // Picker notes active linked session
  const view = pickerMessage(c.cfg, c.db, 10, true);
  assert.match(view.text, /until \/unlink or \/new/);

  // Second turn resumes existing session without --model/--effort
  await handle(c, dm('second turn', { message_thread_id: 10 }, 4));
  const resumeCall = c.cliCalls.find(args => args[0] === 'session' && args[1] === 'resume');
  assert.ok(resumeCall);
  assert.ok(!resumeCall.includes('--model'));
  assert.ok(!resumeCall.includes('--effort'));
});

test('aside() passes --model and --effort flags to CLI executable and sender forwards reply_markup', async t => {
  const dir = temp(t);
  const fakeAside = join(dir, 'fake-aside.mjs');
  writeFileSync(fakeAside, `#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)));\n`);
  chmodSync(fakeAside, 0o755);

  const cfg = { aside: fakeAside, account: 'u0', owner: 42, bot: 123 };
  const withModel = JSON.parse(await aside(cfg, 'hello', { model: 'aside/instant', effort: 'low' }));
  assert.ok(withModel.includes('--model') && withModel[withModel.indexOf('--model') + 1] === 'aside/instant');
  assert.ok(withModel.includes('--effort') && withModel[withModel.indexOf('--effort') + 1] === 'low');

  const effortOnly = JSON.parse(await aside(cfg, 'hello', { model: null, effort: 'xhigh' }));
  assert.ok(!effortOnly.includes('--model'));
  assert.ok(effortOnly.includes('--effort') && effortOnly[effortOnly.indexOf('--effort') + 1] === 'xhigh');

  const withoutModel = JSON.parse(await aside(cfg, 'hello', { model: null, effort: null }));
  assert.ok(!withoutModel.includes('--model'));
  assert.ok(!withoutModel.includes('--effort'));

  const db = ledger(':memory:');
  t.after(() => db.close());
  const posted = [];
  const send = sender(async (m, b) => { posted.push({ m, b }); return { message_id: 9 }; }, cfg, db);
  await send('Pick', 'tasks', false, { reply_markup: { inline_keyboard: [[{ text: 'Fast', callback_data: 'model:fast' }]] } });
  assert.deepEqual(posted[0].b.reply_markup, { inline_keyboard: [[{ text: 'Fast', callback_data: 'model:fast' }]] });
});

test('CLI models subcommand prints configured and saved models offline', t => {
  const home = temp(t);
  const state = join(home, '.aside-bridge');
  mkdirSync(state, { mode: 0o700 });
  writeFileSync(join(state, 'config.json'), JSON.stringify({
    owner: 42,
    bot: 123,
    aside: '/usr/bin/true',
    account: 'u0',
    jobs: { example: 'Check' },
    syncAsideModels: false,
    models: [{ key: 'fast', label: 'Fast', model: 'aside/instant', effort: 'low' }]
  }), { mode: 0o600 });
  writeFileSync(join(state, 'bot.key'), '123:dummy-token', { mode: 0o600 });
  const out = execFileSync(process.execPath, [join(process.cwd(), 'bridge.mjs'), 'models'], {
    env: { ...process.env, HOME: home },
    encoding: 'utf8'
  });
  assert.match(out, /Default model: Aside default/);
  assert.match(out, /Available \(1\): aside\(1\)/);
});

test('live Aside sync reads ~/.aside/u/<N> providers and 2-step provider->model picker works', async t => {
  const dir = temp(t);
  const acct = join(dir, 'u', '0');
  mkdirSync(join(acct, 'cache'), { recursive: true });
  writeFileSync(join(acct, 'models.json'), JSON.stringify({
    providers: {
      'my-hub': {
        models: Array.from({ length: 10 }, (_, i) => ({ id: 'group/m' + (i + 1), name: 'Model ' + (i + 1) }))
      }
    }
  }));
  writeFileSync(join(acct, 'credentials.json'), JSON.stringify({ 'openai-codex': { token: 'redacted' }, 'claude-code': { token: 'redacted' } }));
  writeFileSync(join(acct, 'cache', 'models.json'), JSON.stringify({
    '["models","provider-catalog","openai-codex"]': { value: { models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' }], visibleModelIds: ['gpt-6.3-astra'] } },
    '["models","provider-catalog","anthropic"]': { value: { models: [{ id: 'claude-opus-5-6', name: 'Claude Opus 5.6' }], visibleModelIds: ['claude-opus-5-6'] } }
  }));
  writeFileSync(join(acct, 'settings.json'), JSON.stringify({
    defaultModel: { provider: 'my-hub', modelId: 'group/m1', thinkingLevel: 'low', speed: 'standard' }
  }));

  const c = fixture(t, ':memory:', { syncAsideModels: true, asideHome: dir, models: [] });
  await handle(c, dm('/model', {}, 100));
  assert.match(c.sent[0].text, /Model: Aside default \(my-hub\/group\/m1\)/);
  assert.match(c.sent[0].text, /Reasoning: Aside default \(Low\)/);
  assert.deepEqual(modelFlags(resolveModel(c.cfg, c.db, 0)), []);
  const rootBtns = c.sent[0].extra.reply_markup.inline_keyboard.flat();
  assert.ok(rootBtns.some(b => b.text === 'my-hub (10)' && b.callback_data === 'mp:0:0'));
  assert.ok(rootBtns.some(b => b.text === 'openai-codex (1)' && b.callback_data === 'mp:1:0'));
  assert.ok(rootBtns.some(b => b.text === 'claude-code (1)' && b.callback_data === 'mp:2:0'));

  await handle(c, cb('mp:0:0', {}, 101));
  const p0Btns = c.apiCalls.at(-2).body.reply_markup.inline_keyboard.flat();
  assert.ok(p0Btns.some(b => b.text === 'Model 1' && b.callback_data === 'ms:0:0:0'));
  assert.ok(p0Btns.some(b => b.text === 'Next ›' && b.callback_data === 'mp:0:1'));

  await handle(c, cb('mp:0:1', {}, 102));
  const p1Btns = c.apiCalls.at(-2).body.reply_markup.inline_keyboard.flat();
  assert.ok(p1Btns.some(b => b.text === 'Model 10' && b.callback_data === 'ms:0:9:1'));

  await handle(c, cb('ms:0:9:1', {}, 103));
  assert.equal(resolveModel(c.cfg, c.db, 0).model, 'my-hub/group/m10');

  assert.match(await handle(c, dm('/model claude-opus-5-6 --reasoning high', {}, 104)), /Claude Opus 5.6/);
  assert.equal(resolveModel(c.cfg, c.db, 0).model, 'claude-code/claude-opus-5-6');
  assert.equal(resolveModel(c.cfg, c.db, 0).effort, 'high');
});
