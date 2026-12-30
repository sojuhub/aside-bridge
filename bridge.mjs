import {createEngine} from './engine.mjs';
import {manage,scheduleReply,startClock} from './automation.mjs';
import { DatabaseSync } from 'node:sqlite';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { windows, findTool, childEnv, keyData } from './platform.mjs';
import { mkdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

import {sessionStore,startTurn,syncLinks,linkLocal} from './continuity.mjs';
import {transcribe,downloadVoice} from './voice.mjs';
import {modelFlags,modelStore,resolveModel,parseModelArgs,pickerMessage,handleModelCallback,reasoningPickerMessage,selectModel,selectReasoning,modelsSummary} from './models.mjs';

const root = join(homedir(), '.aside-bridge');
const settings = join(root, 'config.json');
const keyFile = join(root, 'bot.key');
const script = fileURLToPath(import.meta.url);
const taskName = /^[a-z][a-z0-9-]{0,39}$/;
const privatePath = p => windows || !(statSync(p).mode & 0o077);
const hint = '/model • /reasoning • /schedule help • /jobs • /schedules • /run example • /status • /ask <task> (opt-in)';
class Notice extends Error {}
function check(ok, msg) { if (!ok) throw new Notice(msg); }
function safe(err) { return err instanceof Notice ? err.message : 'Unexpected error. Check your local setup; no automatic replay.'; }

export function ledger(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, state TEXT, started INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS single_flight ON runs(state) WHERE state='started';
    CREATE TABLE IF NOT EXISTS topics (bot INTEGER,owner INTEGER,role TEXT,thread INTEGER,verified INTEGER DEFAULT 0,
      PRIMARY KEY(bot,owner,role), UNIQUE(bot,owner,thread));
    CREATE TABLE IF NOT EXISTS schedules (name TEXT PRIMARY KEY, time TEXT NOT NULL, zone TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS offsets (bot INTEGER PRIMARY KEY, next INTEGER);`);
  const engine=createEngine(db);
  return {
    engine,
    ...sessionStore(db),
    ...modelStore(db),
    topics: cfg => db.prepare('SELECT role,thread,verified FROM topics WHERE bot=? AND owner=?').all(cfg.bot,cfg.owner),
    reserve: (cfg,role) => db.prepare('INSERT OR IGNORE INTO topics(bot,owner,role) VALUES (?,?,?)').run(cfg.bot,cfg.owner,role).changes,
    bind: (cfg,role,id,ok) => db.prepare('INSERT INTO topics VALUES (?,?,?,?,?) ON CONFLICT(bot,owner,role) DO UPDATE SET thread=excluded.thread,verified=excluded.verified').run(cfg.bot,cfg.owner,role,id,Number(ok)),
    schedules: () => db.prepare('SELECT name,time,zone,created FROM schedules ORDER BY time,name').all(),
    add(name,time,zone,now=Date.now()) {
      check(typeof name==='string' && taskName.test(name) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time),'Expected task and HH:MM (24h).');
      dateKey(name,zone);
      check(!engine.owns(name),'This task already has a v2 schedule.');
      const out=db.prepare('INSERT OR IGNORE INTO schedules VALUES (?,?,?,?)').run(name,time,zone,now);
      if (!out.changes) {
        const old=db.prepare('SELECT time,zone FROM schedules WHERE name=?').get(name);
        check(old.time===time && old.zone===zone,'Different time already registered. Check schedule list before removing the original.');
      }
    },
    remove(name) { check(db.prepare('DELETE FROM schedules WHERE name=?').run(name).changes,'No matching built-in schedule.'); },
    has: id => !!db.prepare('SELECT 1 FROM runs WHERE id=?').get(id),
    busy: () => !!db.prepare("SELECT 1 FROM runs WHERE state='started'").get(),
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
      if (!res.ok || !data.ok) {
        const error=new Notice(`Telegram ${method} failed (${res.status}). Check the bot and existing pollers.`);
        error.definitelyRejected=data.ok===false && data.error_code===429;
        throw error;
      }
      return data.result;
    } catch (e) {
      if (e instanceof Notice) throw e;
      throw new Notice(`Telegram ${method} unavailable. Delivery unknown.`);
    }
  };
}

export async function aside(cfg, prompt, selection) {
  const { stdout } = await promisify(execFile)(cfg.aside, ['exec','--host','local','--account',cfg.account,
    '--permission','guard',...modelFlags(selection),'--timeout','5m','--',prompt], {
    timeout:320000, maxBuffer:2**20, cwd:homedir(),
    windowsHide:true,env:childEnv(homedir())
  });
  return stdout.trim() || 'CLI finished without a text answer. Check Aside.';
}

const topicNames={tasks:'Direct tasks',reports:'Scheduled reports',alerts:'Action needed'};
const topicHints={tasks:'Send /jobs or /run example here.',reports:'Scheduled results arrive here. /schedules lists built-in times.',alerts:'Check /status here before retrying any failed run.'};
const validId=n=>Number.isSafeInteger(n) && n>0;
export function sender(api,cfg,db) {
  return async (text,route='tasks',fold=false,extra={})=>{
    const rows=db.topics(cfg);
    let thread;
    if(rows.length) {
      const row=rows.find(r=>r.role===route || r.thread===route);
      check(row?.verified && validId(row.thread),'Topic not verified. Inspect node bridge.mjs topics list.');
      thread=row.thread;
    }
    return post(api,cfg,text,thread,fold,extra);
  };
}
async function post(api,cfg,text,thread,fold=false,extra={}) {
  const escape=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  if(fold)text='<blockquote expandable>'+escape(text)+'</blockquote>';
  const msg=await api('sendMessage',{chat_id:cfg.owner,text,protect_content:true,...(fold?{parse_mode:'HTML'}:{}),
    ...(thread ? {message_thread_id:thread}:{}),...(extra?.reply_markup ? {reply_markup:extra.reply_markup}:{}),
    link_preview_options:{is_disabled:true}});
  check(validId(msg?.message_id) && (!thread || (msg.chat?.id===cfg.owner && msg.message_thread_id===thread)),
    'Delivery unknown. Check Telegram; topic receipt did not match.');
  return msg;
}
export async function connectTopics(api,cfg,db,action='setup',role,number) {
  const read=()=>db.topics(cfg);
  const summary=()=>[...Object.keys(topicNames),...read().map(r=>r.role).filter(x=>x.startsWith('chat-'))].map(key=>{
    const row=read().find(r=>r.role===key);
    return `${key}: ${!row?'not configured':row.thread===null?'creation unknown':row.thread+' '+(row.verified?'verified':'unverified')}`;
  }).join('\n');
  if(action==='list') return summary();
  check(['setup','bind','test'].includes(action),'Use topics setup | list | test | bind ROLE THREAD_ID');
  let bot=await api('getMe');
  check(bot.id===cfg.bot && !(await api('getWebhookInfo')).url,'Check bot identity or webhook.');
  if(!bot.has_topics_enabled && action==='setup') {
    try { await api('setMySettings',{has_topics_enabled:true,has_topic_sidebar:true}); }
    catch { /* A lost response can still mean the setting changed. Read it back. */ }
    bot=await api('getMe');
  }
  check(bot.id===cfg.bot && bot.has_topics_enabled,'Enable private Topics for this bot in @BotFather, then run node bridge.mjs topics setup.');
  if(action==='bind') {
    const id=Number(number);
    check((Object.hasOwn(topicNames,role)||/^chat-[a-z0-9-]{1,38}$/.test(role)) && validId(id) && /^\d+$/.test(number),'Use bind tasks|reports|alerts THREAD_ID');
    check(!read().some(x=>x.role!==role && x.thread===id),'Topic already used.');
    check(!db.links(cfg).some(x=>x.thread===read().find(r=>r.role===role)?.thread),'Unlink the existing session first.');
    await post(api,cfg,topicHints[role]||'Conversation ready.',id);
    db.bind(cfg,role,id,true); return summary();
  }
  for(const [key,title] of Object.entries(topicNames)) {
    const row=read().find(r=>r.role===key);
    if(row?.verified && action!=='test') continue;
    let id=row?.thread;
    if(!row && action==='setup') {
      check(db.reserve(cfg,key),'A topic operation is already in progress.');
      try {
        const created=await api('createForumTopic',{chat_id:cfg.owner,name:title});
        id=created?.message_thread_id;
        if(validId(id)) db.bind(cfg,key,id,false);
      } catch { throw new Notice(`Creation of ${key} uncertain. Inspect the bot; use topics bind, not another create.`); }
    }
    check(validId(id),`Missing ${key}. Inspect Telegram, bind the thread, then resume setup.`);
    await post(api,cfg,topicHints[key],id);
    db.bind(cfg,key,id,true);
    if(key!=='alerts') await sleep(1100);
  }
  return summary();
}

export async function run(ctx, id, prompt, route='tasks', selection) {
  if (!ctx.db.claim(id)) return 'Already completed. No repeat.';
  let answer;
  const picked = selection !== undefined ? selection : resolveModel(ctx.cfg, ctx.db, typeof route === 'number' ? route : 0);
  try { answer = await ctx.execute(ctx.cfg,prompt,picked); }
  catch { throw new Notice(`Unresolved ${id}. Aside may still be running. Inspect locally; no replay.`); }
  try {
    const text = ctx.cfg.shareAnswers === true ? answer : 'CLI finished. Read the answer in Aside.';
    const receipt = await ctx.send(`[${id}]\n` + (text.length>3500 ? text.slice(0,3500)+'\n[truncated]' : text),route);
    check(receipt?.message_id, 'No receipt.');
  } catch {
    ctx.db.finish(id,'delivery-unknown');
    throw new Notice('Delivery unknown. Check the chat and Aside; do not rerun the task.');
  }
  ctx.db.finish(id,'done');
}

export async function newTopic(ctx,role) {
  const {cfg,db,api}=ctx;
  check(cfg.continuity===true && /^chat-[a-z0-9-]{1,38}$/.test(role),'Enable conversations first.');
  const old=db.topics(cfg).find(r=>r.role===role);
  if(old?.verified)return old.thread;
  check(db.reserve(cfg,role),'Creation uncertain. Inspect topics list and bind manually.');
  const t=(await api('createForumTopic',{chat_id:cfg.owner,name:'💬 Aside'}))?.message_thread_id;
  check(validId(t),'Missing topic ID. Inspect Telegram before retrying.');
  db.bind(cfg,role,t,false);
  await post(api,cfg,'Conversation ready. Send a message here. /unlink disconnects without deleting.',t);
  db.bind(cfg,role,t,true);return t;
}

export async function handle(ctx, update, now=Date.now()) {
  const {cfg,db} = ctx;
  if (update.callback_query) {
    const cq = update.callback_query;
    const cm = cq.message;
    if (!cm || cm.chat?.type !== 'private' || cm.chat.id !== cfg.owner || cq.from?.id !== cfg.owner ||
        cq.from.is_bot || typeof cq.data !== 'string') return;
    const isModel = cq.data.startsWith('model:') || cq.data.startsWith('mp:') || cq.data.startsWith('ms:');
    const isReasoning = cq.data.startsWith('reasoning:');
    if (!isModel && !isReasoning) return;
    if (cm.message_thread_id && db.topics(cfg).length && !db.topics(cfg).some(r=>r.thread===cm.message_thread_id && r.verified)) return;
    const thread = cm.message_thread_id || 0;
    const hasLink = !!db.links(cfg).find(r=>r.thread===thread);
    if (isModel) {
      const res = handleModelCallback(cfg, db, thread, cq.data, hasLink);
      if (!res) return;
      if (!res.ok) {
        if (ctx.api) await ctx.api('answerCallbackQuery',{callback_query_id:cq.id,text:res.toast}).catch(()=>{});
        return;
      }
      if (ctx.api) {
        await ctx.api('editMessageText',{chat_id:cfg.owner,message_id:cm.message_id,text:res.view.text,
          ...(res.view.reply_markup?{reply_markup:res.view.reply_markup}:{})}).catch(()=>{});
        await ctx.api('answerCallbackQuery',{callback_query_id:cq.id,text:res.toast}).catch(()=>{});
      }
      return;
    }
    const res = selectReasoning(cfg, db, thread, cq.data.slice(10));
    if (!res.ok) {
      if (ctx.api) await ctx.api('answerCallbackQuery',{callback_query_id:cq.id,text:'Reasoning option unavailable.'}).catch(()=>{});
      return;
    }
    const view = reasoningPickerMessage(cfg, db, thread, hasLink);
    if (ctx.api) {
      await ctx.api('editMessageText',{chat_id:cfg.owner,message_id:cm.message_id,text:view.text,
        ...(view.reply_markup?{reply_markup:view.reply_markup}:{})}).catch(()=>{});
      await ctx.api('answerCallbackQuery',{callback_query_id:cq.id,text:'Reasoning: '+(res.choice.effort||'default')}).catch(()=>{});
    }
    return;
  }
  const m = update.message;
  if (!m || m.chat?.type !== 'private' || m.chat.id !== cfg.owner || m.from?.id !== cfg.owner ||
      m.from.is_bot || m.forward_origin || m.via_bot || (typeof m.text !== 'string' && !m.voice)) return;
  if (!Number.isSafeInteger(m.date) || Math.abs(now/1000-m.date)>600) return 'Expired. Send a new command.';
  const text = m.text?.trim()||'';
  const thread=m.message_thread_id, id='dm-'+cfg.bot+'-'+update.update_id;
  const topic=db.topics(cfg).find(r=>r.thread===thread && r.verified);
  const chat=cfg.continuity===true && cfg.allowAsk===true && topic && (topic.role==='tasks'||topic.role.startsWith('chat-'));
  if (m.message_thread_id && db.topics(cfg).length && !db.topics(cfg).some(r=>r.thread===m.message_thread_id && r.verified)) return;
  if(chat && text==='/help')return '/model · /reasoning · /new · /session · /unlink · /status · /confirm · /cancel. Type to continue. Busy sessions do not accept additional commands.';
  if(chat && text==='/cancel') {ctx.pending?.delete(thread);return 'Voice preview cleared. No running task stopped.';}
  if(chat && text==='/new') {
    await newTopic(ctx,'chat-'+update.update_id);return;
  }
  if(chat && text==='/unlink') {
    ctx.pending?.delete(thread);
    return db.detach(cfg,thread)?'Disconnected. History kept.':'No idle link to remove.';
  }
  if(chat && text==='/session') {
    const link=db.links(cfg).find(r=>r.thread===thread);
    return link?'Aside session '+link.sid+(link.run?' · running':' · linked'):'No linked session.';
  }
  if(m.voice) {
    if(!chat || !cfg.voice?.engine)return 'Voice is off. Use a verified conversation with local speech enabled.';
    if(db.has(id))return;
    if(db.busy())return 'Busy. Voice not processed. Try again when the run is idle.';
    ctx.pending??=new Map();ctx.pending.delete(thread);
    let transcript;
    try {transcript=(await (ctx.transcribe||transcribe)(ctx,m.voice)).trim();}
    catch {return 'Local recognition failed. Nothing submitted. Send text instead.';}
    if(!transcript || transcript.length>3000)return 'Empty or over 3,000 characters. Nothing submitted. Send a shorter note.';
    if(/password|passcode|secret|api.key|token|\botp\b|비밀번호|인증번호/i.test(transcript))return 'Sensitive speech withheld. Nothing submitted.';
    await ctx.send('🎙 '+transcript+'\n\n/confirm within 2 min, or type a correction instead.',thread,transcript.length>200);
    ctx.pending.set(thread,{transcript,until:Date.now()+120000});return;
  }
  if(text==='/model' || text.startsWith('/model ')) {
    const arg=text.slice(6).trim(), t=thread||0, hasLink=!!db.links(cfg).find(r=>r.thread===t);
    if(!arg) {
      const view=pickerMessage(cfg,db,t,hasLink);
      if(view.reply_markup) { await ctx.send(view.text,thread||'tasks',false,{reply_markup:view.reply_markup}); return; }
      return view.text;
    }
    const parsed=parseModelArgs(arg);
    if(parsed.error) return parsed.error;
    if(!parsed.query) {
      const res=selectReasoning(cfg,db,t,parsed.reasoning);
      if(!res.ok) return 'Unknown reasoning level. Send /reasoning or choose: '+res.levels.join(', ')+', reset';
      return 'Reasoning set to '+(res.choice.effort||'Aside default')+(hasLink?'\nLinked session keeps its existing setting until /unlink or /new.':'');
    }
    const res=selectModel(cfg,db,t,parsed.query,parsed.reasoning);
    if(!res.ok) {
      if(res.error) return res.error;
      const keys=res.choices.map(c=>c.key).join(', ');
      return keys ? 'Unknown model. Send /model or choose: default, '+keys : 'No custom models configured. Add "models" in ~/.aside-bridge/config.json.';
    }
    const extra=parsed.reasoning!==undefined ? ' (reasoning: '+(res.choice.effort||'default')+')' : '';
    return 'Model set to '+res.choice.label+extra+(hasLink?'\nLinked session keeps its existing model until /unlink or /new.':'');
  }
  if(text==='/reasoning' || text.startsWith('/reasoning ')) {
    const arg=text.slice(10).trim(), t=thread||0, hasLink=!!db.links(cfg).find(r=>r.thread===t);
    if(!arg) {
      const view=reasoningPickerMessage(cfg,db,t,hasLink);
      await ctx.send(view.text,thread||'tasks',false,{reply_markup:view.reply_markup});
      return;
    }
    const res=selectReasoning(cfg,db,t,arg);
    if(!res.ok) return 'Unknown reasoning level. Send /reasoning or choose: '+res.levels.join(', ')+', reset';
    return 'Reasoning set to '+(res.choice.effort||'Aside default')+(hasLink?'\nLinked session keeps its existing setting until /unlink or /new.':'');
  }
  if(chat && text==='/confirm') {
    const p=ctx.pending?.get(thread);ctx.pending?.delete(thread);
    if(!p || p.until<Date.now())return 'No active preview. Send a new voice note.';
    return startTurn(ctx,thread,p.transcript,id,resolveModel(cfg,db,thread||0));
  }
  if(chat && (text.startsWith('/run ')))ctx.pending?.delete(thread);
  if (/^(?:예약|\/schedule)(?:\s|$)/u.test(text)) {
    if(!Number.isSafeInteger(update.update_id))return;
    return scheduleReply(ctx,text.replace(/^(?:예약|\/schedule)\s*/u,''),{thread,now,event:update.update_id});
  }
  if (text==='/schedules') return [scheduleList(db),scheduleReply(ctx,'목록')].join('\n').slice(0,3800);
  if (text==='/jobs') return Object.keys(cfg.jobs).join(', ') || 'No tasks configured.';
  if (text==='/status') {
    const last=db.latest();
    return last ? `${last.id}: ${last.state}` : 'No runs yet.';
  }
  if(chat && (text.startsWith('/ask ') || (text && !text.startsWith('/')))) {
    const prompt=text.startsWith('/ask ')?text.slice(5):text;
    check(prompt.length<=3000,'Task too long.');ctx.pending?.delete(thread);
    return startTurn(ctx,thread,prompt,id,resolveModel(cfg,db,thread||0));
  }
  let prompt;
  if (text.startsWith('/run ')) {
    if(db.engine.owns(text.slice(5)))return 'Existing v2 schedule. Check /schedules.';
    prompt = job(cfg,text.slice(5));
  }
  else if (text.startsWith('/ask ') && cfg.allowAsk===true) prompt=text.slice(5);
  else return hint;
  check(prompt.length<=3000,'Task too long.');
  return run(ctx, `dm-${cfg.bot}-${update.update_id}`,prompt,m.message_thread_id||'tasks',resolveModel(cfg,db,thread||0));
}

function job(cfg,name) {
  check(typeof name==='string' && taskName.test(name) && Object.hasOwn(cfg.jobs,name) &&
    typeof cfg.jobs[name]==='string' && cfg.jobs[name].trim(), 'Unknown task. Try /jobs.');
  return cfg.jobs[name];
}
function poll(api,offset,timeout=25) {
  return api('getUpdates',{offset,timeout,limit:10,allowed_updates:['message','callback_query']});
}
export function scheduleList(db) {
  return db.schedules().map(x=>x.name+' '+x.time+' '+x.zone).join('\n') || 'No built-in schedules.';
}
// One local date per task. A short grace period covers Telegram polling and brief sleeps.
export async function tick(ctx,now=new Date()) {
  for(const item of ctx.db.schedules()) {
    const {name,time,zone,created}=item;
    const id=dateKey(name,zone,now);
    if(ctx.db.has(id) || ctx.db.busy()) continue;
    const timeZone=zone==='local'?undefined:zone;
    const local=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone}).format(now);
    const mins=x=>Number(x.slice(0,2))*60+Number(x.slice(3));
    const late=mins(local)-mins(time);
    if(late<0 || late>=10 || created>now.getTime()-late*60000-now.getSeconds()*1000-now.getMilliseconds()) continue;
    try { await run(ctx,id,job(ctx.cfg,name),'reports'); }
    catch(e) {
      console.error(safe(e));
      if(!safe(e).startsWith('Delivery unknown') && ctx.db.has(id)) await ctx.send(safe(e),'alerts').catch(()=>{});
    }
  }
}
async function listen(ctx,api) {
  const {db,cfg}=ctx;
  console.log('Listening for private commands. Ctrl+C to stop.');
  for (;;) {
    if(cfg.continuity===true){
      try {await syncLinks(ctx);}catch{console.error('Session sync unavailable. Check the local CLI.');}
      for(const [key,p] of ctx.pending||[])if(p.until<Date.now())ctx.pending.delete(key);
    }
    await tick(ctx);
    let batch;
    try { batch=await poll(api,db.offset(cfg.bot),cfg.continuity===true?5:25); }
    catch(e) {
      if (/\((401|409)\)/.test(safe(e))) throw e;
      console.error(safe(e)); await sleep(30000); continue;
    }
    for (const u of batch) {
      if (u.update_id<db.offset(cfg.bot)) continue;
      try {
        const reply=await handle(ctx,u);
        if (reply) await ctx.send(reply,u.message.message_thread_id || (u.message.text?.trim()==='/schedules'?'reports':'tasks'));
      } catch(e) {
        console.error(safe(e));
        if (!safe(e).startsWith('Delivery unknown')) await ctx.send(safe(e),'alerts').catch(()=>{});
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
        timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
        automation:{example:{mode:'read',owner:'bridge',alias:'예제 확인',check:'answer',expected:'Example Domain'}},
        jobs:{example:'Visit https://example.com and tell me only the page heading. Do not change anything.'}};
      const db=ledger(join(root,'state.db'));
      db.advance(bot.id,offset); db.close();
      writeFileSync(keyFile,keyData(token,true),{flag:'wx',mode:0o600});
      writeFileSync(settings,JSON.stringify(cfg,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log('Paired. Run: node bridge.mjs bot'); return;
    }
  }
  throw new Notice('Pairing expired. Run setup again.');
}

const quote = str => "'"+str.replaceAll("'", "'\\''")+"'";
const psQuote=value=>"'"+value.replaceAll("'","''")+"'";
export function windowsPlan(owner,name,time,zone,provider,node=process.execPath,file=script,work=join(root,'work')) {
  dateKey(name,zone);
  check(/^([01]\d|2[0-3]):[0-5]\d$/.test(time),'Expected HH:MM.');
  const [h,m]=time.split(':').map(Number);
  const cron=psQuote(`${m} ${h} * * *`);
  const label='aside-bridge-'+name;
  const argv=[node,file,'daily',name,zone];
  if(owner==='hermes') {
    const wrapper=`import subprocess, sys\nsys.exit(subprocess.call(${JSON.stringify(argv)}))\n`;
    return [
      '# PowerShell. Verify hermes cron list first. A Python wrapper runs under Hermes.',
      '& {', "$ErrorActionPreference='Stop'",
      "$base=if ($env:HERMES_HOME) { $env:HERMES_HOME } else { Join-Path $HOME '.hermes' }",
      "$dir=Join-Path $base 'scripts'", '[void][IO.Directory]::CreateDirectory($dir)',
      `$target=Join-Path $dir '${label}.py'`,
      `$bytes=[Text.Encoding]::UTF8.GetBytes(${psQuote(wrapper)})`,
      '$stream=[IO.File]::Open($target,[IO.FileMode]::CreateNew)',
      'try { $stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }',
      `hermes cron create ${cron} --timezone ${psQuote(zone)} --name ${label} --no-agent --script ${label}.py --deliver local`,
      'hermes cron list','}'
    ].join('\n');
  }
  check(owner==='paseo' && /^[a-zA-Z0-9][\w./:-]*$/.test(provider||''),'Supply your Paseo provider.');
  const prompt='Run only the following PowerShell command once, no retries or messages: & '+argv.map(psQuote).join(' ');
  return `# PowerShell. Review paseo schedule ls --all first.\npaseo schedule create --name ${label} --cron ${cron} --timezone ${psQuote(zone)} --provider ${psQuote(provider)} --cwd ${psQuote(work)} ${psQuote(prompt)}\npaseo schedule ls --all`;
}
function installed(tool) { return !!findTool(tool); }
export function schedulers() {
  const hermes=installed('hermes'), paseo=installed('paseo');
  const systemd=installed('systemctl'), codex=installed('codex');
  const mac=process.platform==='darwin' && existsSync('/bin/launchctl');
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'YOUR_IANA_ZONE';
  return [
    mac && 'Mac v2: node bridge.mjs auto help | node mac-agent.mjs preview | MAC-SCHEDULES.md. No external scheduler required.',
    `Optional tools on PATH (not a service check): Hermes ${hermes?'found':'not found'}, Paseo ${paseo?'found':'not found'}.`,
    'Keep the current owner first. Check active system timers, Paseo, Hermes and OS jobs before creating anything.',
    systemd && 'systemctl found: verify systemctl --user list-timers --all and a working route to the desktop. Do not install Aside on a headless scheduler.',
    codex && 'Codex CLI found: only use Codex Automations if independently available and no existing scheduler is suitable. CLI presence alone is insufficient.',
    'Legacy daily options after pairing (schedule add registers immediately): choose only ONE. Keep existing schedules in place.',
    hermes && `Hermes: node bridge.mjs plan hermes example 09:00 ${zone}`,
    paseo && `Paseo: node bridge.mjs plan paseo example 09:00 ${zone} codex (replace codex with your provider)`,
    mac && `Built into macOS (${zone}, no extra install): node bridge.mjs plan mac example 09:00`,
    'Built-in (while bot runs): node bridge.mjs schedule add example 09:00 local'
  ].filter(Boolean).join('\n');
}
function macPlan(name,h,m) {
  check(process.platform==='darwin' && existsSync('/bin/launchctl'),'mac requires macOS launchd.');
  const label=`local.aside-bridge.${name}`;
  const xml = value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const argv=[process.execPath,script,'daily',name,'local'].map(v=>`<string>${xml(v)}</string>`).join('\n');
  const plist=`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>
${argv}
</array>
<key>StartCalendarInterval</key><dict>
<key>Hour</key><integer>${h}</integer>
<key>Minute</key><integer>${m}</integer>
</dict></dict></plist>`;
  return [
    '# macOS local clock. Check for duplicate schedules in other tools first.',
    '(', 'set -euC', 'umask 077', 'domain="gui/$(id -u)"',
    `file="$HOME/Library/LaunchAgents/${label}.plist"`,
    `if [ -e "$file" ] || /bin/launchctl print "$domain/${label}" >/dev/null 2>&1; then echo 'Already present; inspect before changing.'; exit 1; fi`,
    'mkdir -p "$HOME/Library/LaunchAgents"',
    `printf '%s\\n' ${quote(plist)} > "$file"`,
    '/usr/bin/plutil -lint "$file"',
    '/bin/launchctl bootstrap "$domain" "$file"',
    `/bin/launchctl print "$domain/${label}"`, ')'
  ].join('\n');
}

export function dateKey(name,zone,now=new Date()) {
  check(taskName.test(name) && typeof zone==='string' && /^[A-Za-z0-9_+/-]+$/.test(zone),'Check task and IANA timezone.');
  try { return name+'-'+new Intl.DateTimeFormat('sv-SE',zone==='local'?{}:{timeZone:zone}).format(now); }
  catch { throw new Notice('Invalid IANA timezone.'); }
}
export function plan(owner,name,time,zone,provider) {
  if(owner==='mac') check(zone===undefined && provider===undefined,'mac uses your Mac clock. Omit the timezone or use Hermes or Paseo.');
  else check(zone!=='local','Supply an IANA timezone.');
  dateKey(name,owner==='mac'?'local':zone);
  check(/^([01]\d|2[0-3]):[0-5]\d$/.test(time),'Expected HH:MM (24h).');
  const [h,m]=time.split(':').map(Number);
  if(owner==='mac') return macPlan(name,h,m);
  if(owner==='codex' || owner==='systemd') {
    const line=[process.execPath,script,'daily',name,zone].map(windows?psQuote:quote).join(' ');
    return [owner==='codex'?'Codex Automations (preview only; verify availability and cost first).':'Existing systemd user timer (preview only; requires an already configured desktop execution route).',
      'Check for duplicate or paused jobs. Run daily at '+time+' in '+zone+' on the paired desktop as its signed-in user.',
      'Run exactly once, no retry or additional message:',(windows?'& ':'')+line,
      'Verify registration and next run in the scheduler. Never install a second trigger.'].join('\n');
  }
  const cron=quote(`${m} ${h} * * *`);
  if(windows) return windowsPlan(owner,name,time,zone,provider);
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
  if(!windows) process.umask(0o077);
  if (!action || action==='help') {
    console.log('node install.mjs --check | node install.mjs | node bridge.mjs topics setup | topics list | topics test | topics bind ROLE THREAD_ID | link SESSION_ID THREAD_ID | models | auto help | auto add TASK RULE | auto list | auto all | auto history ID | auto edit ID RULE | auto pause/resume/cancel ID | schedule add TASK HH:MM [ZONE] | schedule list | schedule remove TASK | schedulers | bot | plan mac TASK HH:MM | doctor | run TASK | daily TASK ZONE | plan systemd|codex|hermes|paseo TASK HH:MM ZONE [PROVIDER] | status | resolve ID inspected'); return;
  }
  if(action==='auto' && (!args.length || args[0]==='help')) {
    console.log('node bridge.mjs auto add TASK RULE | list | all | history ID | edit ID RULE | pause ID | resume ID | cancel ID\nExample: node bridge.mjs auto add example "내일 오전 9시"\nAllowlisted reads only. See MAC-SCHEDULES.md.'); return;
  }
  if(action==='schedulers') { console.log(schedulers()); return; }
  mkdirSync(root,{recursive:true,mode:0o700});
  check(privatePath(root),'Restrict ~/.aside-bridge to mode 700.');
  mkdirSync(join(root,'work'),{recursive:true});
  if(action==='setup') return setup(...args);
  check(existsSync(settings) && privatePath(settings),'Run node install.mjs or restrict config.json to mode 600.');
  const cfg=JSON.parse(readFileSync(settings,'utf8'));
  check(Number.isSafeInteger(cfg.owner) && cfg.owner>0 && Number.isSafeInteger(cfg.bot) && cfg.bot>0 &&
    isAbsolute(cfg.aside) && cfg.account && cfg.jobs,'Invalid configuration.');
  if(action==='auto') {
    const db=ledger(join(root,'state.db'));
    try {console.log(manage({cfg,db},args.join(' ')));}
    catch(error){throw new Notice(error.message);}
    finally {db.close();}
    return;
  }
  if(action==='schedule' || action==='plan') {
    const db=ledger(join(root,'state.db'));
    try {
      const [op,name,time,zone='local']=args;
      if(action==='schedule') {
        if(op==='add' && [3,4].includes(args.length)) { job(cfg,name); db.add(name,time,zone); }
        else if(op==='remove' && args.length===2) db.remove(name);
        else check(op==='list' && args.length===1,'Use schedule list | add TASK HH:MM [ZONE] | remove TASK');
        console.log(scheduleList(db)); return;
      }
      check(!db.engine.owns(name) && !db.schedules().some(row=>row.name===name),'This task already has a built-in schedule.');
    } finally { db.close(); }
  }
  if(action==='plan') {
    job(cfg,args[1]);
    if(['hermes','paseo'].includes(args[0])) check(installed(args[0]),args[0]+' not found on PATH. Run node bridge.mjs schedulers to see alternatives.');
    console.log(plan(...args)); return;
  }
  check(existsSync(keyFile) && privatePath(keyFile),'Missing bot.key or permissions too broad. Use mode 600.');
  const token=keyData(readFileSync(keyFile,'utf8').trim(),false);
  check(token.split(':')[0]===String(cfg.bot),'Unexpected bot ID.');
  const api=telegram(token);
  const db=ledger(join(root,'state.db'));
  const send=sender(api,cfg,db);
  const ctx={cfg,db,send,execute:aside,api,download:path=>downloadVoice(token,path)};
  try {
    if(action==='link') {
      check(cfg.continuity===true && cfg.allowAsk===true && /^[a-zA-Z0-9_][\w-]{0,127}$/.test(args[0]||''),'Enable conversations and supply a session ID.');
      const thread=Number(args[1]);
      check(validId(thread),'Supply a verified conversation thread number.');
      await linkLocal(ctx,args[0],thread);
      console.log('Linked. Previous answer not forwarded.');
    } else if(action==='topics') {
      check(args.length>0,'Use topics list | setup | test | bind ROLE THREAD_ID');
      console.log(await connectTopics(api,cfg,db,...args));
    }
    else if(action==='models') console.log(modelsSummary(cfg,db));
    else if(action==='status') console.log(db.latest() || 'No runs yet.');
    else if(action==='doctor') {
      console.log(schedulers());
      execFileSync(cfg.aside,['--version'],{stdio:'ignore',timeout:8000});
      check((await api('getMe')).id===cfg.bot && !(await api('getWebhookInfo')).url,'Check bot identity and webhook.');
      console.log('CLI installed; Telegram reachable. Browser authentication and delivery not tested.');
    } else if(action==='resolve') {
      check(args[1]==='inspected','Inspect the original session first. Use resolve ID inspected.');
      db.finish(args[0],'reviewed');
      for(const row of db.links(cfg))if(row.run===args[0]){row.run=null;row.progress=null;db.save(cfg,row);}
      console.log('Closed without replay.');
    } else if(action==='bot') {
      const stopClock=startClock(ctx);
      try { await listen(ctx,api); } finally { await stopClock(); }
    }
    else if(action==='run' || action==='daily') {
      check(!db.engine.owns(args[0]),'Existing v2 schedule. Check auto list; no manual or external replay.');
      const prompt=job(cfg,args[0]);
      const id=action==='daily' ? dateKey(...args.slice(0,2)) : `manual-${randomBytes(8).toString('hex')}`;
      try {
        const result=await run(ctx,id,prompt,action==='daily'?'reports':'tasks');
        if(result) console.log(result);
      } catch(e) {
        if (!safe(e).startsWith('Delivery unknown')) await send(safe(e),'alerts').catch(()=>{});
        throw e;
      }
    } else throw new Notice('Unknown command. Run node bridge.mjs help.');
  } finally { db.close(); }
}
if(process.argv[1] && (windows ? process.argv[1].toLowerCase()===script.toLowerCase() : process.argv[1]===script)) main(process.argv.slice(2)).catch(err=>{console.error(safe(err));process.exitCode=1;});
