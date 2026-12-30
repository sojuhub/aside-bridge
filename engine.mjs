import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {nextAfter,latestDue} from './rules.mjs';

const leaseMs=600_000, maxAttempts=3;
const retryAt=(now,attempts)=>now+60_000*attempts;
const live="state IN ('active','paused','held')";
const fields=['name','rule','route','account','scope','graceMs'];
function check(ok,message) { if(!ok) throw Error(message); }
function time(ms) {
  check(Number.isSafeInteger(ms) && Math.abs(ms)<=8.64e15,'Invalid timestamp.');
  return ms;
}
function timing(rule) {
  if(rule.kind!=='until') return rule;
  return {...rule,expiresAt:rule.expiresAt??8.64e15,maxRuns:rule.maxRuns??Number.MAX_SAFE_INTEGER};
}
function schedule(row) {
  if(!row) return;
  return {...row,rule:JSON.parse(row.rule),route:JSON.parse(row.route),scope:JSON.parse(row.scope)};
}

export function createEngine(sql) {
  sql.exec(`PRAGMA main.journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS engine_schedules(
      id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, rule TEXT NOT NULL, route TEXT NOT NULL,
      account TEXT NOT NULL, scope TEXT NOT NULL, graceMs INTEGER NOT NULL, state TEXT NOT NULL, nextAt INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS engine_live ON engine_schedules(name) WHERE ${live};
    CREATE TABLE IF NOT EXISTS engine_runs(
      id TEXT PRIMARY KEY NOT NULL, scheduleId TEXT NOT NULL REFERENCES engine_schedules(id),
      account TEXT NOT NULL, dueAt INTEGER NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      evidence TEXT NOT NULL DEFAULT '', startedAt INTEGER, finishedAt INTEGER, leaseUntil INTEGER,
      notification TEXT NOT NULL DEFAULT 'none', notifyAttempts INTEGER NOT NULL DEFAULT 0, notifyAt INTEGER,
      UNIQUE(scheduleId,dueAt));
    CREATE UNIQUE INDEX IF NOT EXISTS engine_flight ON engine_runs(account) WHERE status='running';
    CREATE INDEX IF NOT EXISTS engine_outbox ON engine_runs(notifyAt) WHERE notifyAt IS NOT NULL;
    CREATE INDEX IF NOT EXISTS engine_sending ON engine_runs(leaseUntil) WHERE notification='sending';
    CREATE INDEX IF NOT EXISTS engine_unresolved ON engine_runs(account) WHERE status='unknown';`);
  const get=(q,...args)=>sql.prepare(q).get(...args);
  const all=(q,...args)=>sql.prepare(q).all(...args);
  const write=(q,...args)=>sql.prepare(q).run(...args).changes;
  // Never hold a SQLite transaction across a callback. Both claims commit before dispatch.
  function atomic(fn) {
    sql.exec('BEGIN IMMEDIATE');
    try { const result=fn(); sql.exec('COMMIT'); return result; }
    catch(error) { sql.exec('ROLLBACK'); throw error; }
  }
  function read(id) {
    const row=schedule(get('SELECT * FROM engine_schedules WHERE id=?',id));
    check(row,'Unknown schedule.');
    return row;
  }
  const current=name=>schedule(get(`SELECT * FROM engine_schedules WHERE name=? AND ${live}`,name));
  const runById=id=>({...get('SELECT * FROM engine_runs WHERE id=?',id)});
  function setState(id,state,nextAt=null) {
    write('UPDATE engine_schedules SET state=?,nextAt=? WHERE id=?',state,nextAt,id);
    return read(id);
  }
  function insert({id=randomUUID(),name,rule,route,account,scope,graceMs=300_000},now) {
    time(now);
    check([id,name,account].every(x=>typeof x==='string' && x.trim() && x===x.trim()),'Invalid schedule identity.');
    check([route,scope,rule].every(x=>x && typeof x==='object' && !Array.isArray(x)),'Expected JSON objects.');
    check(Number.isSafeInteger(graceMs) && graceMs>=0,'Invalid grace period.');
    check(['once','recurring','until'].includes(rule.kind),'Invalid rule.');
    time(rule.firstAt);
    if(rule.expiresAt!=null) check(time(rule.expiresAt)>=rule.firstAt,'Invalid expiry.');
    if(rule.maxRuns!=null) check(Number.isSafeInteger(rule.maxRuns) && rule.maxRuns>0,'Invalid run limit.');
    check(rule.kind!=='until' || rule.maxRuns!=null || rule.expiresAt!=null,'Until requires a stop condition.');
    if(rule.kind!=='once') nextAfter(timing(rule),rule.firstAt);
    const spec=JSON.parse(JSON.stringify({name,rule,route,account,scope,graceMs}));
    const existing=schedule(get('SELECT * FROM engine_schedules WHERE id=?',id)) || current(name);
    if(existing) {
      check(fields.every(k=>isDeepStrictEqual(existing[k],spec[k])),'Schedule already registered with different settings.');
      return existing;
    }
    write(`INSERT INTO engine_schedules VALUES(?,?,?,?,?,?,?,'active',?)`,id,name,JSON.stringify(rule),
      JSON.stringify(route),account,JSON.stringify(scope),graceMs,rule.firstAt);
    return read(id);
  }
  function editable(id) {
    const s=read(id);
    check(!get("SELECT 1 FROM engine_runs WHERE scheduleId=? AND status='running'",id),'Schedule is running.');
    return s;
  }
  function cancel(id) {
    const s=editable(id);
    if(s.state==='cancelled') return s;
    check(['active','paused','held'].includes(s.state),'Schedule already ended.');
    write("UPDATE engine_runs SET status='cancelled' WHERE scheduleId=? AND status='retryable'",id);
    return setState(id,'cancelled');
  }
  function replace(id,input,now) {
    const s=editable(id);
    check(['active','paused'].includes(s.state),'Cannot replace held or ended schedule.');
    check(input.name===s.name && input.id!==id,'Replace needs the same name and a new ID.');
    cancel(id);
    const next=insert(input,now);
    check(next.state==='active','Replacement ID already used.');
    return s.state==='paused'?setState(next.id,'paused',next.nextAt):next;
  }
  function toggle(id,pause,now) {
    const s=editable(id);
    check(['active','paused'].includes(s.state),'Cannot change held or ended schedule.');
    if(pause) return setState(id,'paused',s.nextAt);
    if(s.state==='active') return s;
    time(now);
    let next=s.nextAt;
    if(s.rule.kind!=='once' && next<now && !get("SELECT 1 FROM engine_runs WHERE scheduleId=? AND status='retryable'",id))
      next=nextAfter(timing(s.rule),now-1) ?? next;
    return setState(id,'active',next);
  }

  // Called in the claim or completion transaction: advancing the schedule and
  // enqueueing its receipt must be indivisible, including on restart.
  function finish(s,r,now,status,evidence) {
    const {rule}=s;
    let state='active', next=null, report=true;
    if(status==='retryable') {
      next=retryAt(now,r.attempts);
      if(r.attempts>=maxAttempts) status='failed';
      else if(rule.expiresAt!=null && next>rule.expiresAt) status='expired';
      else report=false;
    }
    if(status==='unmet' && rule.kind!=='until') status='failed';
    if(status==='unmet' && rule.expiresAt!=null && now>=rule.expiresAt) status='expired';
    if(status==='verified' || status==='unmet' || status==='missed') {
      if(rule.kind==='once') state=status==='verified'?'completed':'held';
      else if(status==='verified' && rule.kind==='until') state='completed';
      else {
        next=nextAfter(timing(rule),r.dueAt);
        if(next==null) status='expired';
        else report=status==='verified';
      }
    }
    if(status==='unknown' || status==='failed') state='held';
    if(status==='expired') state='expired';
    write(`UPDATE engine_runs SET status=?,evidence=?,finishedAt=?,leaseUntil=NULL,notification=?,notifyAt=? WHERE id=?`,
      status,evidence,now,report?'pending':'none',report?now:null,r.id);
    setState(s.id,state,state==='active'?next:null);
  }
  function recover(now) {
    for(const r of all("SELECT * FROM engine_runs WHERE status='running' AND leaseUntil<=?",now))
      finish(read(r.scheduleId),r,now,'unknown','Execution lease expired. Inspect before continuing.');
    write(`UPDATE engine_runs SET notification='unknown',leaseUntil=NULL
      WHERE notification='sending' AND leaseUntil<=?`,now);
  }
  function claim(id,now) {
    const s=read(id);
    if(s.state!=='active' || s.nextAt>now) return;
    if(get(`SELECT 1 FROM engine_runs r JOIN engine_schedules s ON s.id=r.scheduleId
      WHERE r.account=? AND (r.status='running' OR (r.status='unknown' AND s.state='held'))`,s.account)) return;
    const due=latestDue(timing(s.rule),now);
    if(due==null) return;
    let r=get("SELECT * FROM engine_runs WHERE scheduleId=? AND status='retryable'",id);
    if(!r && due<s.nextAt) return;
    if(r && r.dueAt<due) {
      write("UPDATE engine_runs SET status='missed',evidence='Superseded by a newer occurrence.' WHERE id=?",r.id);
      r=null;
    }
    if(!r) {
      r={id:randomUUID(),dueAt:due,attempts:0};
      write(`INSERT INTO engine_runs(id,scheduleId,account,dueAt,status) VALUES(?,?,?,?,'running')`,r.id,id,s.account,due);
    }
    if(s.rule.expiresAt!=null && now>s.rule.expiresAt)
      return finish(s,r,now,'expired','Deadline passed.');
    if(now-due>s.graceMs)
      return finish(s,r,now,'missed','Outside the grace period.');
    write(`UPDATE engine_runs SET status='running',attempts=attempts+1,startedAt=?,finishedAt=NULL,leaseUntil=? WHERE id=?`,
      now,now+leaseMs,r.id);
    return {s,r:runById(r.id)};
  }
  async function dispatch(id,clock,execute) {
    const job=atomic(()=>claim(id,time(clock())));
    if(!job) return;
    const runId=job.r.id;
    let status='unknown', evidence='';
    try {
      const result=await execute(job.s,job.r);
      if(typeof result?.evidence==='string') evidence=result.evidence;
      if(['verified','unmet','retryable','unknown'].includes(result?.status)) status=result.status;
    } catch { /* No proof that the action did not happen. */ }
    atomic(()=>{
      const r=runById(runId);
      if(r.status==='running') finish(read(id),r,time(clock()),status,evidence);
    });
  }
  async function deliver(id,clock,notify) {
    const job=atomic(()=>{
      const now=time(clock());
      if(!write(`UPDATE engine_runs SET notification='sending',notifyAttempts=notifyAttempts+1,notifyAt=NULL,leaseUntil=?
        WHERE id=? AND notification IN ('pending','failed') AND notifyAt<=?`,now+leaseMs,id,now)) return;
      const r=runById(id);
      return {r,s:read(r.scheduleId)};
    });
    if(!job) return;
    const attempts=job.r.notifyAttempts;
    let result;
    try { result=await notify(job.s,job.r); } catch { /* A lost receipt is not a known failure. */ }
    if(!['sent','failed'].includes(result)) result='unknown';
    const next=result==='failed' && attempts<maxAttempts?retryAt(time(clock()),attempts):null;
    write(`UPDATE engine_runs SET notification=?,notifyAt=?,leaseUntil=NULL WHERE id=? AND notification='sending'`,result,next,id);
  }
  async function tick(now,{execute,notify,clock=()=>now}) {
    time(now);
    check(typeof execute==='function' && typeof notify==='function','Missing engine callbacks.');
    atomic(()=>recover(now));
    const due=all("SELECT id FROM engine_schedules WHERE state='active' AND nextAt<=? ORDER BY nextAt,rowid",now);
    for(const {id} of due) await dispatch(id,clock,execute);
    for(const {id} of all('SELECT id FROM engine_runs WHERE notifyAt<=? ORDER BY notifyAt,rowid',time(clock())))
      await deliver(id,clock,notify);
  }
  return {
    add:(input,now=Date.now())=>atomic(()=>insert(input,now)),
    list:()=>all('SELECT * FROM engine_schedules ORDER BY rowid').map(schedule),
    owns:name=>!!current(name),
    pause:id=>atomic(()=>toggle(id,true)),
    resume:(id,now=Date.now())=>atomic(()=>toggle(id,false,now)),
    cancel:id=>atomic(()=>cancel(id)),
    replace:(id,input,now=Date.now())=>atomic(()=>replace(id,input,now)),
    history:id=>all('SELECT * FROM engine_runs WHERE scheduleId=? ORDER BY dueAt DESC',id).map(r=>({...r})),
    tick
  };
}
