import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const EFFORT_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultrabrowse']);
const EFFORTS = new Set(EFFORT_LEVELS);
const EFFORT_ALIASES = Object.freeze({ none: 'off' });
const EFFORT_LABELS = Object.freeze({
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  ultrabrowse: 'Ultrabrowse'
});
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/i;
const MAX_MODELS = 100;
const PAGE_SIZE = 8;
const RESERVED = new Set(['default', 'reset']);
const DEFAULT_CHOICE = Object.freeze({ key: 'default', provider: 'aside', model: null, effort: null, label: 'Aside default' });

function cleanLabel(value, fallback) {
  const raw = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  const text = raw || fallback;
  return Array.from(text).slice(0, 40).join('');
}

function readJson(path) {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null; }
  catch { return null; }
}

function accountIndex(account) {
  const match = /^u(\d+)(?::|$)/.exec(String(account || 'u0').trim());
  return match ? match[1] : '0';
}

export function normalizeEffort(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  const mapped = EFFORT_ALIASES[raw] || raw;
  return EFFORTS.has(mapped) ? mapped : null;
}

function autoKey(model, used, index) {
  const tail = model.split('/').at(-1) || model;
  const base = tail.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|[-._]+$/g, '').slice(0, 24);
  const stem = base && !RESERVED.has(base) ? base : 'm' + index;
  if (!used.has(stem)) return stem;
  for (let n = 2; n < 200; n++) {
    const candidate = stem.slice(0, 20) + '-' + n;
    if (!used.has(candidate)) return candidate;
  }
  return 'm' + index;
}

export function syncAsideModels(cfg) {
  if (cfg?.syncAsideModels === false) return { items: [], asideDefault: null };
  const asideHome = typeof cfg?.asideHome === 'string' && cfg.asideHome.trim()
    ? cfg.asideHome.trim()
    : join(homedir(), '.aside');
  const acctDir = join(asideHome, 'u', accountIndex(cfg?.account));
  if (!existsSync(acctDir)) return { items: [], asideDefault: null };

  const raw = [];
  const populatedProviders = new Set();

  // 1. Custom / synced providers from ~/.aside/u/<N>/models.json
  const userModels = readJson(join(acctDir, 'models.json'));
  if (userModels?.providers && typeof userModels.providers === 'object') {
    for (const [provider, pCfg] of Object.entries(userModels.providers)) {
      if (!Array.isArray(pCfg?.models) || !pCfg.models.length) continue;
      populatedProviders.add(provider);
      for (const m of pCfg.models) {
        if (!m || typeof m.id !== 'string') continue;
        const full = `${provider}/${m.id}`;
        if (!MODEL_ID.test(full)) continue;
        raw.push({ provider, model: full, label: cleanLabel(m.name, m.id) });
      }
    }
  }

  // 2. Connected built-in providers from credentials.json (provider names only, never token values)
  const creds = readJson(join(acctDir, 'credentials.json'));
  const credKeys = new Set(creds && typeof creds === 'object' ? Object.keys(creds) : []);
  const cacheModels = readJson(join(acctDir, 'cache', 'models.json')) || {};
  const codexCache = readJson(join(acctDir, 'cache', 'openai-codex-models.json'));

  const addCachedProvider = (provider, cacheKey, filterIds = null) => {
    if (populatedProviders.has(provider)) return;
    const entry = cacheModels[cacheKey]?.value;
    if (!Array.isArray(entry?.models)) return;
    const allow = filterIds ? new Set(filterIds) : (Array.isArray(entry.visibleModelIds) && entry.visibleModelIds.length ? new Set(entry.visibleModelIds) : null);
    const ordered = allow
      ? [...allow].map(id => entry.models.find(m => m?.id === id)).filter(Boolean)
      : entry.models;
    for (const m of ordered) {
      if (!m || typeof m.id !== 'string') continue;
      const full = `${provider}/${m.id}`;
      if (!MODEL_ID.test(full)) continue;
      raw.push({ provider, model: full, label: cleanLabel(m.name, m.id) });
    }
    if (ordered.length) populatedProviders.add(provider);
  };

  if (credKeys.has('openai-codex')) {
    const codexIds = Array.isArray(codexCache?.catalog?.modelIds) ? codexCache.catalog.modelIds : null;
    addCachedProvider('openai-codex', '["models","provider-catalog","openai-codex"]', codexIds);
  }
  if (credKeys.has('claude-code')) {
    addCachedProvider('claude-code', '["models","provider-catalog","anthropic"]');
  }
  if (credKeys.has('xai-grok-oauth')) {
    addCachedProvider('xai-grok-oauth', '["models","provider-catalog","xai"]');
  }

  // 3. Built-in Aside models (aside/normal, aside/instant)
  const asideCatalog = readJson(join(acctDir, 'cache', 'aside-models-catalog.json'))?.catalog
    || cacheModels['["models","aside-catalog","v2"]']?.value;
  if (Array.isArray(asideCatalog?.models)) {
    for (const id of ['normal', 'instant']) {
      const m = asideCatalog.models.find(x => x?.id === id);
      if (m) raw.push({ provider: 'aside', model: `aside/${id}`, label: cleanLabel(m.name, id) });
    }
  }

  // 4. Live default from settings.json
  const settings = readJson(join(acctDir, 'settings.json'));
  const dm = settings?.defaultModel;
  const asideDefault = dm?.provider && dm?.modelId
    ? { model: `${dm.provider}/${dm.modelId}`, effort: normalizeEffort(dm.thinkingLevel) }
    : null;

  return { items: raw, asideDefault };
}

export function catalog(cfg) {
  const items = [];
  const usedKeys = new Set(RESERVED);
  const seenModels = new Set();

  const pushEntry = (entry) => {
    if (items.length >= MAX_MODELS || !entry) return;
    const model = typeof entry.model === 'string' ? entry.model.trim()
      : (typeof entry.id === 'string' ? entry.id.trim() : '');
    if (!MODEL_ID.test(model) || seenModels.has(model.toLowerCase())) return;
    let effort = null;
    if (entry.effort !== undefined && entry.effort !== null && entry.effort !== '') {
      effort = normalizeEffort(String(entry.effort));
      if (!effort) return;
    }
    let key = typeof entry.key === 'string' ? entry.key.trim().toLowerCase() : '';
    if (key) {
      if (!KEY_RE.test(key) || usedKeys.has(key)) return;
    } else {
      key = autoKey(model, usedKeys, items.length + 1);
      if (!KEY_RE.test(key) || usedKeys.has(key)) return;
    }
    usedKeys.add(key);
    seenModels.add(model.toLowerCase());
    const provider = typeof entry.provider === 'string' && entry.provider.trim()
      ? entry.provider.trim()
      : (model.includes('/') ? model.split('/')[0] : 'custom');
    const fallback = effort ? `${model} (${effort})` : model;
    items.push({ key, provider, model, effort, label: cleanLabel(entry.label, fallback) });
  };

  if (Array.isArray(cfg?.models)) {
    for (const raw of cfg.models) {
      pushEntry(typeof raw === 'string' ? { model: raw } : (raw && typeof raw === 'object' ? raw : null));
    }
  }
  const synced = syncAsideModels(cfg);
  for (const item of synced.items) pushEntry(item);
  return items;
}

export function groupByProvider(items) {
  const groups = [];
  const map = new Map();
  for (const item of items) {
    let g = map.get(item.provider);
    if (!g) { g = { provider: item.provider, items: [] }; map.set(item.provider, g); groups.push(g); }
    g.items.push(item);
  }
  return groups;
}

export function modelFlags(selection) {
  const flags = [];
  if (typeof selection?.model === 'string' && MODEL_ID.test(selection.model)) {
    flags.push('--model', selection.model);
  }
  const effort = normalizeEffort(selection?.effort);
  if (effort) {
    flags.push('--effort', effort);
  }
  return flags;
}

const normThread = thread => (Number.isSafeInteger(thread) && thread > 0 ? thread : 0);

export function modelStore(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS models (
    bot INTEGER, owner INTEGER, thread INTEGER, model TEXT, effort TEXT,
    PRIMARY KEY(bot, owner, thread)
  );`);
  function writeRow(cfg, thread, model, effort) {
    const t = normThread(thread);
    const m = model || null;
    const e = effort || null;
    if (!m && !e) {
      sql.prepare('DELETE FROM models WHERE bot=? AND owner=? AND thread=?').run(cfg.bot, cfg.owner, t);
      return;
    }
    sql.prepare('INSERT INTO models VALUES (?,?,?,?,?) ON CONFLICT(bot,owner,thread) DO UPDATE SET model=excluded.model, effort=excluded.effort')
      .run(cfg.bot, cfg.owner, t, m, e);
  }
  return {
    getModel(cfg, thread = 0) {
      return sql.prepare('SELECT model, effort FROM models WHERE bot=? AND owner=? AND thread=?')
        .get(cfg.bot, cfg.owner, normThread(thread)) || null;
    },
    setModel(cfg, thread = 0, model, effort) {
      const prev = this.getModel(cfg, thread);
      const nextEffort = effort === undefined ? (prev?.effort ?? null) : effort;
      writeRow(cfg, thread, model, nextEffort);
    },
    setReasoning(cfg, thread = 0, effort) {
      const prev = this.getModel(cfg, thread);
      writeRow(cfg, thread, prev?.model ?? null, effort);
    },
    listModels(cfg) {
      return sql.prepare('SELECT thread, model, effort FROM models WHERE bot=? AND owner=? ORDER BY thread')
        .all(cfg.bot, cfg.owner);
    }
  };
}

export function resolveModel(cfg, db, thread = 0) {
  const items = catalog(cfg);
  const saved = db?.getModel ? db.getModel(cfg, thread) : null;

  let base = { ...DEFAULT_CHOICE, source: 'aside-default' };
  if (saved?.model) {
    const match = items.find(x => x.model === saved.model);
    if (match) base = { ...match, source: 'topic' };
  }
  if (base.source === 'aside-default' && typeof cfg?.defaultModel === 'string' && cfg.defaultModel.trim()) {
    const q = cfg.defaultModel.trim().toLowerCase();
    const match = items.find(x => x.key === q || x.model.toLowerCase() === q);
    if (match) base = { ...match, source: 'config' };
  }

  const savedEffort = normalizeEffort(saved?.effort);
  const configEffort = normalizeEffort(cfg?.defaultReasoning ?? cfg?.defaultEffort);
  let effort = null;
  let effortSource = 'aside-default';
  if (savedEffort) {
    effort = savedEffort;
    effortSource = 'topic';
  } else if (base.effort) {
    effort = base.effort;
    effortSource = 'model';
  } else if (configEffort) {
    effort = configEffort;
    effortSource = 'config';
  }

  return { ...base, effort, effortSource };
}

export function parseModelArgs(raw) {
  const tokens = typeof raw === 'string' ? raw.trim().split(/\s+/).filter(Boolean) : [];
  let reasoning = undefined;
  const rest = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '--reasoning' || tok === '--effort') {
      const next = tokens[++i];
      if (!next) return { error: 'Supply a reasoning level after ' + tok + '.' };
      reasoning = next;
    } else if (tok.startsWith('--reasoning=')) {
      reasoning = tok.slice('--reasoning='.length);
    } else if (tok.startsWith('--effort=')) {
      reasoning = tok.slice('--effort='.length);
    } else {
      rest.push(tok);
    }
  }
  return { query: rest.join(' '), reasoning };
}

function findModel(items, query) {
  const q = query.trim().toLowerCase();
  const exact = items.find(x => x.key === q || x.model.toLowerCase() === q || x.model.toLowerCase().endsWith('/' + q));
  if (exact) return { match: exact };
  const partial = items.filter(x => x.model.toLowerCase().includes(q) || x.label.toLowerCase().includes(q));
  if (partial.length === 1) return { match: partial[0] };
  return { match: null, ambiguous: partial.slice(0, 6) };
}

export function selectModel(cfg, db, thread = 0, query, reasoning) {
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const items = catalog(cfg);
  let nextEffort = undefined;
  if (reasoning !== undefined) {
    const r = String(reasoning).trim().toLowerCase();
    if (RESERVED.has(r)) nextEffort = null;
    else {
      const normalized = normalizeEffort(r);
      if (!normalized) return { ok: false, error: 'Unknown reasoning level. Choose: ' + EFFORT_LEVELS.join(', ') + ', or reset.' };
      nextEffort = normalized;
    }
  }
  if (RESERVED.has(q)) {
    db.setModel(cfg, thread, null, nextEffort);
    return { ok: true, choice: resolveModel(cfg, db, thread) };
  }
  const { match, ambiguous } = findModel(items, q);
  if (!match) {
    if (ambiguous?.length) {
      return { ok: false, error: 'Multiple matches: ' + ambiguous.map(x => x.model).join(', ') };
    }
    return { ok: false, choices: items };
  }
  db.setModel(cfg, thread, match.model, nextEffort);
  return { ok: true, choice: resolveModel(cfg, db, thread) };
}

export function selectReasoning(cfg, db, thread = 0, query) {
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (RESERVED.has(q)) {
    db.setReasoning(cfg, thread, null);
    return { ok: true, choice: resolveModel(cfg, db, thread) };
  }
  const effort = normalizeEffort(q);
  if (!effort) return { ok: false, levels: EFFORT_LEVELS };
  db.setReasoning(cfg, thread, effort);
  return { ok: true, choice: resolveModel(cfg, db, thread) };
}

export function pickerMessage(cfg, db, thread = 0, hasLink = false, viewState = null) {
  const items = catalog(cfg);
  const current = resolveModel(cfg, db, thread);
  const { asideDefault } = syncAsideModels(cfg);
  const detail = current.model && current.label !== current.model
    ? ` (${current.model})`
    : (current.source === 'aside-default' && asideDefault?.model ? ` (${asideDefault.model})` : '');
  const effortText = current.effort
    ? `${EFFORT_LABELS[current.effort]} (${current.effortSource})`
    : (asideDefault?.effort ? `Aside default (${EFFORT_LABELS[asideDefault.effort]})` : 'Aside default');
  const lines = [`Model: ${current.label}${detail}`, `Reasoning: ${effortText}`];
  if (hasLink) lines.push('Linked session keeps its existing model until /unlink or /new.');
  if (!items.length) {
    lines.push('No models found in Aside or config.json.');
    return { text: lines.join('\n') };
  }

  const groups = groupByProvider(items);
  // Flat picker when <= 8 models across <= 2 providers (keeps small configs simple)
  if (items.length <= PAGE_SIZE && groups.length <= 2 && !viewState?.providerIdx) {
    lines.push('Tap a button below or send /model <name>. Use /reasoning for effort.');
    const hasConfigDefault = typeof cfg?.defaultModel === 'string' && items.some(x => x.key === cfg.defaultModel.trim().toLowerCase() || x.model.toLowerCase() === cfg.defaultModel.trim().toLowerCase());
    const choices = hasConfigDefault ? items : [...items, DEFAULT_CHOICE];
    const rows = [];
    let row = [];
    for (const item of choices) {
      const active = item.key === current.key && (item.model ?? null) === (current.model ?? null);
      const btn = { text: (active ? '✓ ' : '') + item.label, callback_data: 'model:' + item.key };
      if (btn.text.length > 20) {
        if (row.length) { rows.push(row); row = []; }
        rows.push([btn]);
      } else {
        row.push(btn);
        if (row.length === 2) { rows.push(row); row = []; }
      }
    }
    if (row.length) rows.push(row);
    return { text: lines.join('\n'), reply_markup: { inline_keyboard: rows } };
  }

  // 2-step Hermes-style provider -> model picker
  if (Number.isInteger(viewState?.providerIdx) && groups[viewState.providerIdx]) {
    const pIdx = viewState.providerIdx;
    const g = groups[pIdx];
    const totalPages = Math.max(1, Math.ceil(g.items.length / PAGE_SIZE));
    const page = Math.min(Math.max(0, viewState.page || 0), totalPages - 1);
    const slice = g.items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    lines.push(`Provider: ${g.provider} (${g.items.length} models · page ${page + 1}/${totalPages})`);
    const rows = slice.map((item, offset) => {
      const mIdx = page * PAGE_SIZE + offset;
      const active = item.model === current.model;
      return [{ text: (active ? '✓ ' : '') + item.label, callback_data: `ms:${pIdx}:${mIdx}:${page}` }];
    });
    if (totalPages > 1) {
      const nav = [];
      if (page > 0) nav.push({ text: '‹ Prev', callback_data: `mp:${pIdx}:${page - 1}` });
      if (page + 1 < totalPages) nav.push({ text: 'Next ›', callback_data: `mp:${pIdx}:${page + 1}` });
      if (nav.length) rows.push(nav);
    }
    rows.push([
      { text: '← Providers', callback_data: 'mp:root' },
      { text: 'Reset', callback_data: 'ms:reset' }
    ]);
    return { text: lines.join('\n'), reply_markup: { inline_keyboard: rows } };
  }

  lines.push(`Synced ${items.length} models across ${groups.length} providers. Pick a provider or send /model <name>.`);
  const rows = [];
  let row = [];
  groups.forEach((g, pIdx) => {
    const active = current.model && current.provider === g.provider;
    const btn = { text: `${active ? '✓ ' : ''}${g.provider} (${g.items.length})`, callback_data: `mp:${pIdx}:0` };
    if (btn.text.length > 20) {
      if (row.length) { rows.push(row); row = []; }
      rows.push([btn]);
    } else {
      row.push(btn);
      if (row.length === 2) { rows.push(row); row = []; }
    }
  });
  if (row.length) rows.push(row);
  rows.push([{ text: (current.source === 'aside-default' ? '✓ ' : '') + 'Aside default (reset)', callback_data: 'ms:reset' }]);
  return { text: lines.join('\n'), reply_markup: { inline_keyboard: rows } };
}

export function handleModelCallback(cfg, db, thread, data, hasLink = false) {
  if (data === 'mp:root') {
    return { ok: true, view: pickerMessage(cfg, db, thread, hasLink, null), toast: 'Providers' };
  }
  const mp = /^mp:(\d+):(\d+)$/.exec(data);
  if (mp) {
    const pIdx = Number(mp[1]), page = Number(mp[2]);
    const groups = groupByProvider(catalog(cfg));
    if (!groups[pIdx]) return { ok: false, toast: 'Provider list changed. Send /model again.' };
    return { ok: true, view: pickerMessage(cfg, db, thread, hasLink, { providerIdx: pIdx, page }), toast: groups[pIdx].provider };
  }
  if (data === 'ms:reset') {
    const res = selectModel(cfg, db, thread, 'reset');
    return { ok: true, view: pickerMessage(cfg, db, thread, hasLink, null), toast: 'Model: ' + res.choice.label };
  }
  const ms = /^ms:(\d+):(\d+):(\d+)$/.exec(data);
  if (ms) {
    const pIdx = Number(ms[1]), mIdx = Number(ms[2]), page = Number(ms[3]);
    const groups = groupByProvider(catalog(cfg));
    const item = groups[pIdx]?.items[mIdx];
    if (!item) return { ok: false, toast: 'Model list changed. Send /model again.' };
    const res = selectModel(cfg, db, thread, item.model);
    return { ok: true, view: pickerMessage(cfg, db, thread, hasLink, { providerIdx: pIdx, page }), toast: 'Model: ' + res.choice.label };
  }
  if (data.startsWith('model:')) {
    const res = selectModel(cfg, db, thread, data.slice(6));
    if (!res.ok) return { ok: false, toast: 'Model option no longer available.' };
    return { ok: true, view: pickerMessage(cfg, db, thread, hasLink, null), toast: 'Model: ' + res.choice.label };
  }
  return null;
}

export function reasoningPickerMessage(cfg, db, thread = 0, hasLink = false) {
  const current = resolveModel(cfg, db, thread);
  const { asideDefault } = syncAsideModels(cfg);
  const label = current.effort
    ? EFFORT_LABELS[current.effort]
    : (asideDefault?.effort ? `Aside default · ${EFFORT_LABELS[asideDefault.effort]}` : 'Aside default');
  const scope = current.effortSource === 'topic' ? 'topic override'
    : current.effortSource === 'model' ? 'model preset'
    : current.effortSource === 'config' ? 'config default' : 'Aside default';
  const modelDetail = current.source === 'aside-default' && asideDefault?.model ? ` (${asideDefault.model})` : '';
  const lines = [`Reasoning: ${label} (${scope})`, `Model: ${current.label}${modelDetail}`];
  if (hasLink) lines.push('Linked session keeps its existing setting until /unlink or /new.');
  lines.push('Tap a level below or send /reasoning <level>.');
  const grid = [
    ['off', 'minimal', 'low'],
    ['medium', 'high', 'xhigh'],
    ['max', 'ultrabrowse']
  ];
  const rows = grid.map(group => group.map(lv => ({
    text: (current.effort === lv ? '✓ ' : '') + EFFORT_LABELS[lv],
    callback_data: 'reasoning:' + lv
  })));
  rows.push([{
    text: (current.effortSource !== 'topic' ? '✓ ' : '') + 'Reset (default)',
    callback_data: 'reasoning:reset'
  }]);
  return { text: lines.join('\n'), reply_markup: { inline_keyboard: rows } };
}

export function modelsSummary(cfg, db) {
  const items = catalog(cfg);
  const groups = groupByProvider(items);
  const def = resolveModel(cfg, db, 0);
  const { asideDefault } = syncAsideModels(cfg);
  const modelDetail = def.model
    ? ' (' + def.model + ')'
    : (def.source === 'aside-default' && asideDefault?.model ? ' (' + asideDefault.model + ')' : '');
  const effortDetail = def.effort
    ? def.effort + ' (' + def.effortSource + ')'
    : (asideDefault?.effort ? 'Aside default (' + asideDefault.effort + ')' : 'Aside default');
  const lines = [
    `Default model: ${def.label}${modelDetail}`,
    `Default reasoning: ${effortDetail}`
  ];
  if (groups.length) {
    lines.push(`Available (${items.length}): ` + groups.map(g => `${g.provider}(${g.items.length})`).join(', '));
  } else {
    lines.push('Available: none');
  }
  const saved = db?.listModels ? db.listModels(cfg) : [];
  if (saved.length) {
    lines.push('Saved: ' + saved.map(r => `${r.thread ? 'thread ' + r.thread : 'dm'}=${r.model || 'default'}${r.effort ? '@' + r.effort : ''}`).join(', '));
  }
  return lines.join('\n');
}
