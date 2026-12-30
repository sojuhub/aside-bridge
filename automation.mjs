import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { parseRule } from './rules.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const terminal = new Set(['completed','expired','cancelled']);
const fail = message => { throw new ScheduleError(message); };
class ScheduleError extends Error {}
const usage = '예약 example 내일 오전 9시 · 예약 목록 · 예약 기록 ID · 예약 변경 ID 매일 09:00 · 예약 중지/재개/취소 ID';
const words = {all:'전체',list:'목록',history:'기록',pause:'중지',resume:'재개',cancel:'취소',edit:'변경'};
const states = {active:'활성',paused:'정지',held:'대조 필요',completed:'종료',cancelled:'취소',expired:'만료'};
function when(ms,zone) {
  return ms == null ? '없음' : new Intl.DateTimeFormat('sv-SE',{timeZone:zone,dateStyle:'short',timeStyle:'medium'}).format(ms);
}
function describe(s) {
  const {rule:r}=s;
  return `${s.id} · ${s.name} · ${states[s.state] || s.state}\n${s.scope.text} (${r.zone}) · 다음: ${when(s.nextAt,r.zone)}`+
    (r.kind==='until'?` · 최대 ${r.maxRuns}회, 조건 충족 시 종료`:'');
}
function policy(cfg,name) {
  if(!/^[a-z][a-z0-9-]{0,39}$/.test(name) || !Object.hasOwn(cfg.jobs,name) || typeof cfg.jobs[name]!=='string' || !cfg.jobs[name].trim()) fail('등록된 작업명을 사용하세요. /jobs');
  const p=cfg.automation?.[name];
  if(!p || p.owner!=='bridge' || p.mode!=='read' || !['answer','receipt'].includes(p.check)) fail('로컬 설정에서 이 작업의 예약 소유자와 읽기 검증 규칙을 먼저 지정하세요.');
  if(p.check==='answer' && (typeof p.expected!=='string' || !p.expected.trim() || (p.unmet!==undefined && (typeof p.unmet!=='string'||!p.unmet.trim()||p.unmet.trim()===p.expected.trim())))) fail('검증값 설정을 확인하세요.');
  if(p.check==='receipt' && (typeof p.directory!=='string'||!isAbsolute(p.directory))) fail('증빙 폴더는 절대 경로여야 합니다.');
  return {p,digest:hash([cfg.jobs[name],p,cfg.aside])};
}
function binding(ctx,thread) {
  const {db,cfg}=ctx, rows=db.topics(cfg);
  const row=thread==null?rows.find(t=>t.role==='reports'):rows.find(t=>t.thread===thread);
  if((thread!=null || rows.length) && (!row?.verified || !Number.isSafeInteger(row.thread) || row.thread<1)) fail('검증된 보고 토픽이 없습니다.');
  const sid=row && db.links(cfg).find(l=>l.thread===row.thread)?.sid;
  return {bot:cfg.bot,owner:cfg.owner,thread:row?.thread??null,role:row?.role??null,sid:sid??null};
}
function validRoute(ctx,s) {
  try {
    if(s.account!==ctx.cfg.account) return false;
    const current=binding(ctx,s.route.thread);
    return ['bot','owner','thread','role','sid'].every(k=>current[k]===s.route[k]);
  } catch {return false;}
}
function spec(ctx,id,name,text,thread,now) {
  const {cfg,db}=ctx;
  if(db.schedules().some(r=>r.name===name)) fail('기존 일일 예약과 중복됩니다. 기존 예약을 먼저 확인하세요.');
  const {p,digest}=policy(cfg,name);
  const zone=p.zone??cfg.timeZone??'America/Vancouver';
  let rule;
  try {rule=parseRule(text,now,zone);} catch {fail('시각이나 주기를 확인하세요. 예: 매주 금요일 오후 3시, 오늘 18:00까지 10분마다');}
  if(rule.kind==='until' && p.check==='answer' && !p.unmet) fail('조건 미충족 시 반환값을 먼저 설정하세요.');
  return {id,name,account:cfg.account,route:binding(ctx,thread),rule,scope:{text,digest},graceMs:p.graceMs??7200000};
}
export function manage(ctx,input,{thread,now=Date.now(),event}={}) {
  const engine=ctx.db.engine;
  try {
    const line=input.trim().replace(/\s+/g,' ');
    const args=line.split(' ');
    if(args[0]==='add') args.shift();
    const first=args.shift(), op=Object.hasOwn(words,first)?words[first]:first;
    if(!op || op==='도움말' || op==='help')return usage;
    const rows=engine.list();
    if(op==='전체')return rows.slice().reverse().map(describe).join('\n')||'예약 없음';
    if(op==='목록')return rows.filter(s=>!terminal.has(s.state)).map(describe).join('\n')||'활성·보류 예약 없음';
    const id=event==null?randomUUID():`tg-${ctx.cfg.bot}-${event}`;
    if(['변경','기록','재개','중지','취소'].includes(op)) {
      const old=rows.find(s=>s.id===args[0]);
      if(!old)fail('예약 ID를 확인하세요.');
      if(op==='기록')return [describe(old),...engine.history(old.id).slice(0,10).map(r=>`${when(r.dueAt,old.rule.zone)} · ${r.status} · 알림 ${r.notification} · ${r.attempts}회`)].join('\n');
      if(op==='변경') {
        const found=rows.find(r=>r.id===id); if(found)return describe(found);
        if(terminal.has(old.state)||old.state==='held'||!validRoute(ctx,old))fail('종료·보류·연결 변경된 예약입니다. 원래 결과를 먼저 대조하세요.');
        const replacement=spec(ctx,id,old.name,args.slice(1).join(' '),old.route.thread,now);
        return describe(engine.replace(old.id,replacement,now));
      }
      if(args.length!==1)fail(usage);
      if(op==='재개') {
        if(!validRoute(ctx,old)||policy(ctx.cfg,old.name).digest!==old.scope.digest)fail('연결 또는 작업 정의가 바뀌었습니다.');
        return describe(engine.resume(old.id,now));
      }
      return describe(op==='중지'?engine.pause(old.id):engine.cancel(old.id));
    }
    const found=rows.find(r=>r.id===id); if(found)return describe(found);
    let name=first, text=args.join(' ');
    if(!Object.hasOwn(ctx.cfg.jobs,first)) {
      const natural=line.replace(/(?:해줘|해 줘|해주세요|해 주세요)$/u,'').trim();
      const matches=Object.entries(ctx.cfg.automation||{}).filter(([,p])=>
        typeof p?.alias==='string' && p.alias.trim() && natural.endsWith(' '+p.alias.trim()));
      if(matches.length!==1)fail('작업명이 분명하지 않습니다. /jobs 또는 예약 도움말을 확인하세요.');
      name=matches[0][0];
      text=natural.slice(0,-matches[0][1].alias.trim().length).trim().replace(/에$/u,'');
    }
    if(engine.owns(name))fail('같은 작업의 예약이 있습니다. 예약 목록에서 변경하세요.');
    return describe(engine.add(spec(ctx,id,name,text,thread,now),now));
  } catch(e) {
    if(e instanceof ScheduleError)throw e;
    fail('예약을 변경할 수 없습니다. 실행 중이거나 보류된 기록과 입력값을 확인하세요.');
  }
}
export function scheduleReply(ctx,text,options) {
  try {return manage(ctx,text,options).slice(0,3800);}catch(e){return e instanceof ScheduleError?e.message:'예약 상태를 확인하세요.';}
}
function verify(p,answer,run) {
  if(p.check==='answer') {
    if(answer.trim()===p.expected.trim())return {status:'verified',evidence:'exact-read-match'};
    if(p.unmet && answer.trim()===p.unmet.trim())return {status:'unmet'};
  } else {
    const file=`${p.directory}/${run.id}.json`;
    if(statSync(file).size>4096)return {status:'unknown'};
    const receipt=JSON.parse(readFileSync(file,'utf8'));
    if(receipt.runId===run.id && ['verified','unmet'].includes(receipt.status)) return {status:receipt.status,evidence:hash(receipt)};
  }
  return {status:'unknown'};
}
export function callbacks(ctx) {
  const {cfg,db}=ctx;
  return {
    async execute(s,run) {
      const unknown={status:'unknown'};
      if(!validRoute(ctx,s))return unknown;
      const {p,digest}=policy(cfg,s.name);
      if(digest!==s.scope.digest)return unknown;
      if(db.busy())return {status:'retryable'};
      const key='auto-'+run.id+'-'+run.attempts;
      if(!db.claim(key))return unknown;
      let answer;
      try {
        answer=await ctx.execute(cfg,`Read only. Do not submit, change data, send messages, create files or schedule work. Check ${run.id}.\n${cfg.jobs[s.name]}`);
      } catch {return unknown;}
      db.finish(key,'returned');
      try { return verify(p,answer,run); } catch {return unknown;}
    },
    async notify(s,run) {
      if(!validRoute(ctx,s))return 'unknown';
      const summary={verified:'결과 확인',unknown:'결과 불명. 자동 재실행 중지',missed:'허용 시각 경과',expired:'기한 종료',failed:'실행 실패',unmet:'조건 미충족'};
      try {
        const receipt=await ctx.send(`[${s.name}] ${summary[run.status]??run.status}\n${s.id} · ${run.id}`,s.route.thread??'reports');
        if(!receipt?.message_id || receipt.chat?.id!==s.route.owner || (receipt.message_thread_id??null)!==s.route.thread)return 'unknown';
        return 'sent';
      } catch(e) {return e?.definitelyRejected===true?'failed':'unknown';}
    }
  };
}
export function startClock(ctx,interval=15000) {
  let active;
  const check=()=>{
    if(active)return;
    active=Promise.resolve().then(()=>ctx.db.engine.tick(Date.now(),{...callbacks(ctx),clock:Date.now}))
      .catch(()=>console.error('Scheduler check failed. Inspect local history.')).finally(()=>{active=null;});
  };
  const timer=setInterval(check,interval); check();
  return async()=>{clearInterval(timer);await active;};
}
