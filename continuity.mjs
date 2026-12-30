import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { childEnv } from './platform.mjs';
import { modelFlags } from './models.mjs';

const valid = id => typeof id === 'string' && /^[A-Za-z0-9_][\w-]{0,127}$/.test(id);
const digest = text => createHash('sha256').update(text || '').digest('hex');
const options = { timeout: 20000, maxBuffer: 8*1024*1024, cwd: homedir(), windowsHide:true };
export async function cli(cfg, args) {
  const sep=args.indexOf('--'), flags=['--host','local','--account',cfg.account,'--json'];
  const argv=[...args]; argv.splice(sep<0 ? args.length : sep,0,...flags);
  let stdout;
  try { ({stdout}=await promisify(execFile)(cfg.aside,argv,{...options,env:childEnv(homedir())})); }
  catch(e) { stdout=e.stdout; }
  try { const data=JSON.parse(stdout); if(data?.session?.id || Array.isArray(data?.sessions)) return data; } catch {}
  throw Error('No session receipt');
}
export function titleFor(title) {
  const t=String(title||'').replace(/https?:\/\/\S+|\S+@\S+|\d{5,}/gi,'').replace(/\s+/g,' ').trim();
  if(!t || /password|secret|token|passcode|otp|api.key|비밀번호|인증번호/i.test(t)) return '💬 Aside';
  const icon=/^\p{Extended_Pictographic}/u.test(t)?'':/code|debug|개발|코드/i.test(t)?'💻 ': /research|search|조사|검색/i.test(t)?'🔎 ':'💬 ';
  return icon+Array.from(t.split(' ').slice(0,6).join(' ')).slice(0,48).join('');
}
function allowed(s,id) {
  return valid(id) && s?.id===id && !s.incognito && !s.ephemeral && !s.parentId && !s.routineId && !s.archivedAt &&
    s.trigger?.type==='user' && ['guard','ask'].includes(s.permissionMode);
}
const empty = s => s.status==='idle' && !s.queuedMessages?.length && !s.steeringMessages?.length;
export function sessionStore(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS links(bot INTEGER,owner INTEGER,account TEXT,thread INTEGER,sid TEXT,
    answer TEXT,title TEXT,run TEXT,progress INTEGER,stamp TEXT,PRIMARY KEY(bot,owner,account,thread),UNIQUE(bot,owner,account,sid));`);
  const scope=c=>[c.bot,c.owner,c.account??''];
  return {
    links:c=>sql.prepare('SELECT * FROM links WHERE bot=? AND owner=? AND account=?').all(...scope(c)),
    attach(c,t,sid,answer='',run=null,progress=null) {
      if(!valid(sid)||!Number.isSafeInteger(t)||t<1) throw Error('Invalid link');
      sql.prepare('INSERT INTO links VALUES (?,?,?,?,?,?,?,?,?,?)').run(...scope(c),t,sid,digest(answer),'',run,progress,'');
    },
    save(c,row) { sql.prepare('UPDATE links SET answer=?,title=?,run=?,progress=?,stamp=? WHERE bot=? AND owner=? AND account=? AND thread=? AND sid=?').run(row.answer,row.title,row.run,row.progress,row.stamp,...scope(c),row.thread,row.sid); },
    detach(c,t) {return sql.prepare('DELETE FROM links WHERE bot=? AND owner=? AND account=? AND thread=? AND run IS NULL').run(...scope(c),t).changes;}
  };
}
const call=(ctx,args)=>(ctx.cli||cli)(ctx.cfg,args);
export async function linkLocal(ctx,sid,thread) {
  const {cfg,db}=ctx;
  if(!valid(sid)||!db.topics(cfg).some(r=>r.verified && r.thread===thread && (r.role==='tasks'||r.role.startsWith('chat-')))) throw Error('Select a verified tasks topic');
  const data=await call(ctx,['session','inspect',sid]);
  if(!allowed(data.session,sid)||!empty(data.session)) throw Error('Only idle guarded sessions can be linked');
  db.attach(cfg,thread,sid,data.answer||'');
}
export async function startTurn(ctx,thread,prompt,id,selection) {
  const {cfg,db}=ctx;
  if(db.has(id)) return;
  const row=db.links(cfg).find(r=>r.thread===thread);
  if(db.busy()||row?.run) return 'Busy. No input sent or queued. Check /status or continue in Aside.';
  if(row) {
    const {session}=await call(ctx,['session','inspect',row.sid]);
    if(!allowed(session,row.sid)||!empty(session)) return 'Not idle or no longer eligible. Nothing submitted.';
  }
  if(!db.claim(id))return;
  const args=row?['session','resume',row.sid]:['exec','--permission','guard',...modelFlags(selection)];
  const data=await call(ctx,[...args,'--timeout','1s','--',prompt]);
  const sid=data.session.id;
  if(!allowed(data.session,row?.sid||sid)) throw Error('Inspect the original run locally');
  if(row) { row.run=id; row.stamp=''; db.save(cfg,row); }
  else db.attach(cfg,thread,sid,'',id);
  const active=db.links(cfg).find(r=>r.thread===thread);
  if(!empty(data.session)) {
    try {active.progress=(await ctx.send('⏳ Aside · '+data.session.status,thread)).message_id;db.save(cfg,active);}catch{}
  }
  await reconcile(ctx,active,data);
}
async function reconcile(ctx,row,data) {
  const {cfg,db,api}=ctx, s=data.session;
  if(!allowed(s,row.sid))return;
  if(cfg.syncTitles===true && api && s.title && row.title!==digest(titleFor(s.title))) {
    try {
      const name=titleFor(s.title);
      if(await api('editForumTopic',{chat_id:cfg.owner,message_thread_id:row.thread,name})===true)row.title=digest(name);
    }catch{}
  }
  if(!['idle','interrupted','aborted','errored'].includes(s.status)||s.queuedMessages?.length||s.steeringMessages?.length){db.save(cfg,row);return;}
  const answer=typeof data.answer==='string'?data.answer:'';
  const run=row.run, progress=row.progress;
  row.stamp=String(s.updatedAt??'');
  if(!run && (!answer||digest(answer)===row.answer||s.status!=='idle'||data.error)){db.save(cfg,row);return;}
  const failed=s.status!=='idle'||data.error||!answer;
  const text=failed?'Check this session in Aside. No automatic retry.':cfg.shareAnswers===true?answer:'Answer ready in Aside.';
  // Fence delivery before I/O. Never replay an uncertain Telegram send or browser turn.
  row.answer=digest(answer);row.run=null;row.progress=null;db.save(cfg,row);
  try {
    if(progress && api) await api('editMessageText',{chat_id:cfg.owner,message_id:progress,text:failed?'⚠️ Check Aside':'✓ Aside'}).catch(()=>{});
    for(const part of text.match(/[\s\S]{1,1900}/gu)||[]) {
      const receipt=await ctx.send(part,row.thread);
      if(!receipt?.message_id)throw Error('Missing receipt');
    }
    if(run)db.finish(run,failed?'reviewed-error':'done');
  } catch { if(run)db.finish(run,'delivery-unknown'); throw Error('Inspect delivery'); }
}
export async function syncLinks(ctx) {
  const {cfg,db}=ctx;
  if(cfg.continuity!==true || cfg.allowAsk!==true)return;
  const topics=db.topics(cfg);
  const rows=db.links(cfg).filter(link=>topics.some(t=>t.verified && t.thread===link.thread && (t.role==='tasks'||t.role.startsWith('chat-'))));
  if(!rows.length)return;
  let list;
  if(rows.some(r=>!r.run)) {
    try {list=(await call(ctx,['session','list'])).sessions;}
    catch {console.error('Session list unavailable; checking active runs only.');}
  }
  for(const row of rows) {
    if(!row.run) {
      const s=list?.find(x=>x.id===row.sid);
      if(!s || s.incognito || s.ephemeral || (row.stamp && row.stamp===String(s.updatedAt)))continue;
    }
    try {await reconcile(ctx,row,await call(ctx,['session','inspect',row.sid]));}
    catch {console.error('Session check unavailable. Inspect Aside and /status; do not replay.');}
  }
}
