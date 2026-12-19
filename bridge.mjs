import { DatabaseSync } from 'node:sqlite';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const root = join(homedir(), '.aside-bridge');
const settings = join(root, 'config.json');
const keyFile = join(root, 'bot.key');
const script = fileURLToPath(import.meta.url);
const taskName = /^[a-z][a-z0-9-]{0,39}$/;
const hint = '/jobs • /run example • /status • /ask <task> (opt-in)';
class Notice extends Error {}
function check(ok, msg) { if (!ok) throw new Notice(msg); }
function safe(err) { return err instanceof Notice ? err.message : 'Unexpected error. Check your local setup; no automatic replay.'; }

export function ledger(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, state TEXT, started INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS single_flight ON runs(state) WHERE state='started';
    CREATE TABLE IF NOT EXISTS offsets (bot INTEGER PRIMARY KEY, next INTEGER);`);
  return {
    offset: bot => db.prepare('SELECT next FROM offsets WHERE bot=?').get(bot)?.next ?? 0,
    advance: (bot, next) => db.prepare('INSERT INTO offsets VALUES (?,?) ON CONFLICT(bot) DO UPDATE SET next=max(next,excluded.next)').run(bot,next),
    latest: () => db.prepare('SELECT id,state FROM runs ORDER BY rowid DESC LIMIT 1').get(),
    claim(id) {
      const inserted = db.prepare("INSERT OR IGNORE INTO runs VALUES (?, 'started', ?)").run(id,Date.now());
      if (inserted.changes) return true;
      const prev = db.prepare('SELECT state FROM runs WHERE id=?').get(id);
      if (prev?.state === 'done') return false;
      throw new Notice('Busy or unresolved. Check /status and Aside locally before retrying.');
    },
    finish(id,state) {
      const result = db.prepare("UPDATE runs SET state=? WHERE id=? AND state='started'").run(state,id);
      check(result.changes,'No matching unresolved run.');
    },
    close: () => db.close()
  };
}

export function telegram(token, request=fetch) {
  return async (method,body={}) => {
    try {
      const res = await request(`https://api.telegram.org/bot${token}/${method}`, {
        method:'POST', redirect:'error', headers:{'Content-Type':'application/json'},
        body:JSON.stringify(body), signal:AbortSignal.timeout(40000)
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Notice(`Telegram ${method} failed (${res.status}). Check the bot and existing pollers.`);
      return data.result;
    } catch (e) {
      if (e instanceof Notice) throw e;
      throw new Notice(`Telegram ${method} unavailable. Delivery unknown.`);
    }
  };
}

export async function aside(cfg, prompt) {
  const { stdout } = await promisify(execFile)(cfg.aside, ['exec','--host','local','--account',cfg.account,
    '--permission','guard','--timeout','5m','--',prompt], {
    timeout:320000, maxBuffer:2**20, cwd:homedir(),
    env:{HOME:homedir(),PATH:process.env.PATH,LANG:process.env.LANG || 'en_US.UTF-8'}
  });
  return stdout.trim() || 'CLI finished without a text answer. Check Aside.';
}

export async function run(ctx, id, prompt) {
  if (!ctx.db.claim(id)) return 'Already completed. No repeat.';
  let answer;
  try { answer = await ctx.execute(ctx.cfg,prompt); }
  catch { throw new Notice(`Unresolved ${id}. Aside may still be running. Inspect locally; no replay.`); }
  try {
    const text = ctx.cfg.shareAnswers === true ? answer : 'CLI finished. Read the answer in Aside.';
    const receipt = await ctx.send(`[${id}]\n` + (text.length>3500 ? text.slice(0,3500)+'\n[truncated]' : text));
    check(receipt?.message_id, 'No receipt.');
  } catch {
    ctx.db.finish(id,'delivery-unknown');
    throw new Notice('Delivery unknown. Check the chat and Aside; do not rerun the task.');
  }
  ctx.db.finish(id,'done');
}

export async function handle(ctx, update, now=Date.now()) {
  const {cfg,db} = ctx;
  const m = update.message;
  if (!m || m.chat?.type !== 'private' || m.chat.id !== cfg.owner || m.from?.id !== cfg.owner ||
      m.from.is_bot || m.forward_origin || m.via_bot || typeof m.text !== 'string') return;
  if (!Number.isSafeInteger(m.date) || Math.abs(now/1000-m.date)>600) return 'Expired. Send a new command.';
  const text = m.text.trim();
  if (text==='/jobs') return Object.keys(cfg.jobs).join(', ') || 'No tasks configured.';
  if (text==='/status') {
    const last=db.latest();
    return last ? `${last.id}: ${last.state}` : 'No runs yet.';
  }
  let prompt;
  if (text.startsWith('/run ')) prompt = job(cfg,text.slice(5));
  else if (text.startsWith('/ask ') && cfg.allowAsk===true) prompt=text.slice(5);
  else return hint;
  check(prompt.length<=3000,'Task too long.');
  return run(ctx, `dm-${cfg.bot}-${update.update_id}`,prompt);
}

function job(cfg,name) {
  check(typeof name==='string' && taskName.test(name) && Object.hasOwn(cfg.jobs,name) &&
    typeof cfg.jobs[name]==='string' && cfg.jobs[name].trim(), 'Unknown task. Try /jobs.');
  return cfg.jobs[name];
}
function poll(api,offset) {
  return api('getUpdates',{offset,timeout:25,limit:10,allowed_updates:['message']});
}
async function listen(ctx,api) {
  const {db,cfg}=ctx;
  console.log('Listening for private commands. Ctrl+C to stop.');
  for (;;) {
    let batch;
    try { batch=await poll(api,db.offset(cfg.bot)); }
    catch(e) {
      if (/\((401|409)\)/.test(safe(e))) throw e;
      console.error(safe(e)); await sleep(30000); continue;
    }
    for (const u of batch) {
      if (u.update_id<db.offset(cfg.bot)) continue;
      try {
        const reply=await handle(ctx,u);
        if (reply) await ctx.send(reply);
      } catch(e) {
        console.error(safe(e));
        if (!safe(e).startsWith('Delivery unknown')) await ctx.send(safe(e)).catch(()=>{});
      }
      db.advance(cfg.bot,u.update_id+1);
    }
  }
}

async function setup(binary,account) {
  check(!existsSync(settings) && !existsSync(keyFile),'Already configured. Edit ~/.aside-bridge/config.json locally.');
  check(binary && isAbsolute(binary) && account && /^[\w:.-]+$/.test(account),'Supply the absolute Aside path and account.');
  execFileSync(binary,['--version'],{stdio:'ignore',timeout:8000});
  const token=readFileSync(0,'utf8').trim();
  check(/^\d+:[\w-]+$/.test(token),'Invalid bot token format.');
  const api=telegram(token);
  const bot=await api('getMe');
  check(!(await api('getWebhookInfo')).url,'This bot already has a webhook. Use a dedicated bot.');
  const nonce=randomBytes(18).toString('hex');
  console.log(`Open privately and press Start within 3 minutes:\nhttps://t.me/${bot.username}?start=${nonce}`);
  let offset=0;
  const until=Date.now()+180000;
  while (Date.now()<until) {
    for (const u of await poll(api,offset)) {
      offset=u.update_id+1;
      const m=u.message;
      if (Date.now()>until || m?.chat?.type!=='private' || m.from?.id!==m.chat.id || m.from.is_bot || m.forward_origin || m.text!==`/start ${nonce}`) continue;
      const cfg={owner:m.from.id, bot:bot.id, aside:binary,account,allowAsk:false,shareAnswers:false,
        jobs:{example:'Visit https://example.com and tell me only the page heading. Do not change anything.'}};
      const db=ledger(join(root,'state.db'));
      db.advance(bot.id,offset); db.close();
      writeFileSync(keyFile,token,{flag:'wx',mode:0o600});
      writeFileSync(settings,JSON.stringify(cfg,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log('Paired. Run: node bridge.mjs bot'); return;
    }
  }
  throw new Notice('Pairing expired. Run setup again.');
}

const quote = str => "'"+str.replaceAll("'", "'\\''")+"'";
export function dateKey(name,zone,now=new Date()) {
  check(taskName.test(name) && typeof zone==='string' && /^[A-Za-z0-9_+/-]+$/.test(zone),'Check task and IANA timezone.');
  try { return name+'-'+new Intl.DateTimeFormat('sv-SE',{timeZone:zone}).format(now); }
  catch { throw new Notice('Invalid IANA timezone.'); }
}
export function plan(owner,name,time,zone,provider) {
  dateKey(name,zone);
  check(/^([01]\d|2[0-3]):[0-5]\d$/.test(time),'Expected HH:MM (24h).');
  const [h,m]=time.split(':').map(Number);
  const cron=quote(`${m} ${h} * * *`);
  const cmd=[process.execPath,script,'daily',name,zone].map(quote).join(' ');
  const label=`aside-bridge-${name}`;
  if(owner==='hermes') {
    const file=`${label}.sh`;
    return [
      '# Review hermes cron list first. Default Hermes profile, same machine.',
      `dir="\${HERMES_HOME:-$HOME/.hermes}/scripts"`,
      `mkdir -p "$dir" && (umask 077; set -C; printf '%s\\n' '#!/bin/bash' ${quote('exec '+cmd)} > "$dir/${file}") &&`,
      `hermes cron create ${cron} --timezone ${quote(zone)} --name ${label} --no-agent --script ${file} --deliver local`,
      'hermes cron list'
    ].join('\n');
  }
  check(owner==='paseo' && /^[a-zA-Z0-9][\w./:-]*$/.test(provider||''),'Use hermes or paseo (supply Paseo provider).');
  const prompt=`Run exactly this local command once, no retries, no other tools or messages: ${cmd}`;
  return `# Review paseo schedule ls --all first. A separate agent runs each time.\npaseo schedule create --name ${label} --cron ${cron} --timezone ${quote(zone)} --provider ${quote(provider)} --cwd ${quote(root+'/work')} ${quote(prompt)}\npaseo schedule ls --all`;
}

async function main([action,...args]) {
  process.umask(0o077);
  if (!action || action==='help') {
    console.log('bash setup.sh | node bridge.mjs bot | doctor | run TASK | daily TASK ZONE | plan hermes|paseo TASK HH:MM ZONE [PROVIDER] | status | resolve ID inspected'); return;
  }
  mkdirSync(root,{recursive:true,mode:0o700});
  check(!(statSync(root).mode & 0o077),'Restrict ~/.aside-bridge to mode 700.');
  mkdirSync(join(root,'work'),{recursive:true});
  if(action==='setup') return setup(...args);
  check(existsSync(settings) && !(statSync(settings).mode & 0o077),'Run bash setup.sh or restrict config.json to mode 600.');
  const cfg=JSON.parse(readFileSync(settings,'utf8'));
  check(Number.isSafeInteger(cfg.owner) && cfg.owner>0 && Number.isSafeInteger(cfg.bot) && cfg.bot>0 &&
    isAbsolute(cfg.aside) && cfg.account && cfg.jobs,'Invalid configuration.');
  if(action==='plan') { job(cfg,args[1]); console.log(plan(...args)); return; }
  check(existsSync(keyFile) && !(statSync(keyFile).mode & 0o077),'Missing bot.key or permissions too broad. Use mode 600.');
  const token=readFileSync(keyFile,'utf8').trim();
  check(token.split(':')[0]===String(cfg.bot),'Unexpected bot ID.');
  const api=telegram(token);
  const send=text=>api('sendMessage',{chat_id:cfg.owner,text,protect_content:true,link_preview_options:{is_disabled:true}});
  const db=ledger(join(root,'state.db'));
  const ctx={cfg,db,send,execute:aside};
  try {
    if(action==='status') console.log(db.latest() || 'No runs yet.');
    else if(action==='doctor') {
      execFileSync(cfg.aside,['--version'],{stdio:'ignore',timeout:8000});
      check((await api('getMe')).id===cfg.bot && !(await api('getWebhookInfo')).url,'Check bot identity and webhook.');
      console.log('CLI installed; Telegram reachable. Browser authentication and delivery not tested.');
    } else if(action==='resolve') {
      check(args[1]==='inspected','Inspect the original session first. Use resolve ID inspected.');
      db.finish(args[0],'reviewed'); console.log('Closed without replay.');
    } else if(action==='bot') await listen(ctx,api);
    else if(action==='run' || action==='daily') {
      const prompt=job(cfg,args[0]);
      const id=action==='daily' ? dateKey(...args.slice(0,2)) : `manual-${randomBytes(8).toString('hex')}`;
      try {
        const result=await run(ctx,id,prompt);
        if(result) console.log(result);
      } catch(e) {
        if (!safe(e).startsWith('Delivery unknown')) await send(safe(e)).catch(()=>{});
        throw e;
      }
    } else throw new Notice('Unknown command. Run node bridge.mjs help.');
  } finally { db.close(); }
}
if(process.argv[1]===script) main(process.argv.slice(2)).catch(err=>{console.error(safe(err));process.exitCode=1;});
