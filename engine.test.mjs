import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine} from './engine.mjs';
import {parseRule} from './rules.mjs';

const start=Date.parse('2026-01-02T17:00:00Z'), minute=60_000;
const once='내일 오전 9시', repeat='30분마다', until='오늘 18:00까지 10분마다';
const at=minutes=>start+minutes*minute;
function spec(text=once,overrides={}) {
  return {id:'A',name:'news',rule:parseRule(text,start,'UTC'),account:'primary',
    route:{bot:1,thread:7},scope:{text,check:{value:'ok'}},graceMs:5*minute,...overrides};
}
function fixture(t) {
  const sql=new DatabaseSync(':memory:'); t.after(()=>sql.close());
  const executions=[],reports=[];
  const handlers={
    execute(s,r) { executions.push([s,r]); return {status:'verified',evidence:'match'}; },
    notify(s,r) { reports.push([s,r]); return 'sent'; }
  };
  const restart=()=>createEngine(sql);
  return {e:restart(),restart,executions,reports,handlers};
}

test('stable creation, unique live name, atomic replacement and immutable past identity',t=>{
  const {e,restart}=fixture(t), input=spec();
  const saved=e.add(input,start);
  assert.deepEqual(saved,{...input,state:'active',nextAt:Date.parse('2026-01-03T09:00Z')});
  assert.deepEqual(restart().add({...input,route:{thread:7,bot:1}},start),saved);
  assert.equal(e.add({...input,id:'B'},start).id,'A');
  assert.throws(()=>e.add({...input,id:'B',scope:{}},start));
  assert.throws(()=>e.add({...input,name:'different'},start));
  assert.equal(e.pause('A').state,'paused');
  assert.equal(e.owns('news'),true);
  assert.throws(()=>e.replace('A',spec(repeat,{id:'B',graceMs:-1}),start));
  assert.deepEqual(e.list().map(s=>[s.id,s.state]),[['A','paused']]);
  const b=e.replace('A',spec(repeat,{id:'B'}),start);
  assert.equal(b.state,'paused');
  assert.equal(e.add(input,start).state,'cancelled');
  assert.equal(e.cancel('B').state,'cancelled');
  assert.equal(e.owns('news'),false);
  assert.throws(()=>e.resume('B',start));
  assert.equal(e.add(spec(once,{id:'C'}),start).id,'C');
});

test('once completes once across restarts; late one-off is held and reported',async t=>{
  const {e,restart,handlers,executions,reports}=fixture(t);
  const {nextAt}=e.add(spec(),start);
  await e.tick(nextAt-1,handlers);
  const wake=nextAt+5*minute;
  await restart().tick(wake,handlers);
  await e.tick(wake,handlers);
  assert.equal(executions.length,1);
  assert.equal(reports.length,1);
  const run=e.history('A')[0];
  assert.equal(typeof run.id,'string');
  assert.equal(run.id,reports[0][1].id);
  assert.equal(run.notification,'sent');
  assert.equal(run.evidence,'match');
  assert.equal(e.list()[0].state,'completed');
  e.add(spec(once,{id:'B'}),start);
  await e.tick(wake+1,handlers);
  assert.equal(executions.length,1);
  assert.deepEqual(reports.map(([,r])=>r.status),['verified','missed']);
  assert.equal(e.list()[1].state,'held');
  assert.equal(e.history('B')[0].attempts,0);
  assert.equal(e.owns('news'),true);
});

test('sleep coalesces to the newest occurrence, skips stale slots and paused time',async t=>{
  const {e,handlers,executions,reports}=fixture(t);
  e.add(spec(repeat),start);
  await e.tick(at(94),handlers);
  await e.tick(at(94),handlers);
  await e.tick(at(157),handlers);
  assert.equal(e.list()[0].nextAt,at(180));
  e.pause('A');
  await e.tick(at(180),handlers);
  assert.equal(e.resume('A',at(212)).nextAt,at(240));
  await e.tick(at(212),handlers);
  await e.tick(at(240),handlers);
  assert.deepEqual(executions.map(([,r])=>r.dueAt),[at(90),at(240)]);
  assert.equal(reports.length,2);
  assert.deepEqual(e.history('A').map(r=>r.status),['verified','missed','verified']);
});

test('until stays quiet on unmet, stops immediately at verification',async t=>{
  const {e,handlers,reports}=fixture(t);
  e.add(spec(until),start);
  let count=0;
  handlers.execute=()=>({status:++count===3?'verified':'unmet'});
  for(const n of [0,10,20,30,65]) await e.tick(at(n),handlers);
  assert.equal(count,3);
  assert.deepEqual(reports.map(([,r])=>r.status),['verified']);
  assert.equal(e.list()[0].state,'completed');
  assert.deepEqual(e.history('A').map(r=>r.notification),['sent','none','none']);
});

test('stop at maxRuns, exact final boundary, or expiration during sleep',async t=>{
  for(const [maxRuns,ticks,expected] of [[2,[0,10,20],2],[7,[60,61],1],[7,[61,90],0]]) {
    const {e,handlers,reports}=fixture(t);
    const input=spec(until);input.rule.maxRuns=maxRuns;
    e.add(input,start);
    let count=0;
    handlers.execute=()=>{count++;return {status:'unmet'};};
    for(const n of ticks) await e.tick(at(n),handlers);
    assert.equal(count,expected);
    assert.equal(e.list()[0].state,'expired');
    assert.deepEqual(reports.map(([,r])=>r.status),['expired']);
  }
});

test('only retryable keeps the same run for bounded retries, including restart',async t=>{
  const {e,restart,handlers,reports}=fixture(t);
  e.add(spec(repeat),start);
  const seen=[];
  handlers.execute=(_,r)=>{seen.push(r.id);return {status:'retryable'};};
  for(const n of [30,30,31,32,33,45,60]) await restart().tick(at(n),handlers);
  assert.deepEqual(seen,[seen[0],seen[0],seen[0]]);
  assert.equal(e.history('A').length,1);
  assert.equal(e.history('A')[0].attempts,3);
  assert.deepEqual(reports.map(([,r])=>r.status),['failed']);
  assert.equal(e.list()[0].state,'held');
});

test('unmet outside until, ambiguous callback or invalid result stops dispatch',async t=>{
  for(const execute of [()=>({status:'unmet'}),()=>undefined,()=>({status:'unknown'}),()=>{throw Error('lost');}]) {
    const {e,restart,handlers,reports}=fixture(t);
    e.add(spec(repeat),start);
    await e.tick(at(30),{...handlers,execute});
    await restart().tick(at(60),handlers);
    assert.equal(e.list()[0].state,'held');
    assert.equal(e.history('A').length,1);
    assert.equal(reports.length,1);
    assert.throws(()=>e.resume('A',at(61)));
    assert.throws(()=>e.replace('A',spec(once,{id:'B'}),at(61)));
  }
});

test('competing connections respect account lease; stale completion cannot overwrite unknown',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'bridge-engine-'));
  const open=()=>new DatabaseSync(join(dir,'test.db'));
  const first=open(),second=open();
  t.after(()=>{first.close();second.close();rmSync(dir,{recursive:true,force:true});});
  const e=createEngine(first), other=createEngine(second);
  assert.equal(second.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
  e.add(spec(repeat),start);
  e.add(spec(repeat,{id:'B',name:'blocked'}),start);
  e.add(spec(repeat,{id:'C',name:'independent',account:'other'}),start);
  let release;
  const dispatched=[],reports=[];
  const hooks={
    execute(s) {
      dispatched.push(s.id);
      if(s.id==='A') return new Promise(resolve=>{release=resolve;});
      return {status:'verified'};
    },
    notify(s,r) { reports.push([s.id,r.status]);return 'sent'; }
  };
  const pending=e.tick(at(30),hooks);
  assert.equal(other.history('A')[0].status,'running');
  assert.throws(()=>other.replace('A',spec(once,{id:'D'}),at(30)));
  assert.throws(()=>other.cancel('A'));
  await other.tick(at(30),hooks);
  assert.deepEqual(dispatched,['A','C']);
  await other.tick(at(40),hooks);
  release({status:'verified'});
  await pending;
  await other.tick(at(60),hooks);
  assert.equal(e.history('A')[0].status,'unknown');
  assert.equal(e.list()[0].state,'held');
  assert.deepEqual(dispatched,['A','C','C']);
  assert.deepEqual(reports,[['C','verified'],['A','unknown'],['C','verified']]);
  e.cancel('A');
  await other.tick(at(60),hooks);
  assert.equal(dispatched.at(-1),'B');
});

test('delivery retries known failures only and never repeats completed work',async t=>{
  for(const [outcomes,expected] of [[['failed','sent'],'sent'],[['failed','failed','failed'],'failed'],[['unknown'],'unknown'],[['throw'],'unknown']]) {
    const {e,restart,executions,handlers}=fixture(t);
    const {nextAt}=e.add(spec(),start);
    const sent=[];
    handlers.notify=(_,r)=>{
      const outcome=outcomes[sent.push(r.id)-1];
      if(outcome==='throw') throw Error('receipt lost');
      return outcome;
    };
    for(const n of [0,0,1,2,3,10,60]) await restart().tick(nextAt+n*minute,handlers);
    const [run]=e.history('A');
    assert.deepEqual(sent,Array(outcomes.length).fill(run.id));
    assert.equal(run.notification,expected);
    assert.equal(run.notifyAttempts,outcomes.length);
    assert.equal(run.status,'verified');
    assert.equal(executions.length,1);
  }
});

test('a lost delivery lease is never replayed and a late receipt cannot requeue it',async t=>{
  const {e,restart,executions,handlers}=fixture(t);
  const {nextAt}=e.add(spec(),start);
  let ready,release,count=0;
  const started=new Promise(resolve=>{ready=resolve;});
  handlers.notify=()=>{count++;ready();return new Promise(resolve=>{release=resolve;});};
  const pending=e.tick(nextAt,handlers);
  await started;
  assert.equal(e.history('A')[0].notification,'sending');
  await restart().tick(nextAt,handlers);
  await restart().tick(nextAt+10*minute,handlers);
  release('failed');await pending;
  await restart().tick(nextAt+20*minute,handlers);
  assert.equal(e.history('A')[0].notification,'unknown');
  assert.equal(executions.length,1);
  assert.equal(count,1);
});

test('clock is refreshed across slow callbacks before dispatch and independent retries',async t=>{
  const {e,handlers,executions,reports}=fixture(t);
  const {nextAt}=e.add(spec(),start);
  e.add(spec(once,{id:'B',name:'later'}),start);
  let now=nextAt;
  await e.tick(now,{
    clock:()=>now,
    execute(s,r) { now+=6*minute;return handlers.execute(s,r); },
    notify(s,r) { now+=minute;handlers.notify(s,r);return 'failed'; }
  });
  assert.deepEqual(executions.map(([s])=>s.id),['A']);
  assert.deepEqual(reports.map(([,r])=>r.status),['verified','missed']);
  const [a]=e.history('A'),[b]=e.history('B');
  assert.equal(a.finishedAt,nextAt+6*minute);
  assert.equal(a.notifyAt,nextAt+8*minute);
  assert.equal(b.notifyAt,nextAt+9*minute);
});

test('a safe retry cannot extend the grace period of a one-off',async t=>{
  const {e,handlers,executions,reports}=fixture(t);
  const {nextAt}=e.add(spec(),start);
  await e.tick(nextAt+5*minute,{...handlers,execute:()=>({status:'retryable'})});
  await e.tick(nextAt+6*minute,handlers);
  assert.equal(executions.length,0);
  assert.equal(e.history('A')[0].attempts,1);
  assert.deepEqual(reports.map(([,r])=>r.status),['missed']);
  assert.equal(e.list()[0].state,'held');
});

test('if a slow attempt spans a due time the newest slot supersedes the old retry',async t=>{
  const {e,handlers,executions}=fixture(t);
  const input=spec(until);
  input.rule.maxRuns=2;
  delete input.rule.expiresAt;
  e.add(input,start);
  let now=start;
  await e.tick(start,{...handlers,clock:()=>now,execute:()=>{now=at(10);return {status:'retryable'};}});
  await e.tick(at(11),handlers);
  assert.deepEqual(executions.map(([,r])=>r.dueAt),[at(10)]);
  assert.deepEqual(e.history('A').map(r=>r.status),['verified','missed']);
  assert.equal(e.list()[0].state,'completed');
});
