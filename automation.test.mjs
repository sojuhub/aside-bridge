import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdirSync,writeFileSync,mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {ledger,handle} from './bridge.mjs';
import {manage,startClock,callbacks} from './automation.mjs';
const now=Date.parse('2027-01-03T10:00:00Z');
const config=()=>({bot:12,owner:42,account:'u0',aside:'/unused',jobs:{report:'Read status',legacy:'other'},timeZone:'UTC',automation:{report:{owner:'bridge',mode:'read',check:'answer',expected:'yes',unmet:'no'}}});
function fixture(t){
  const db=ledger(':memory:'),cfg=config(),calls=[],sent=[];
  t.after(()=>db.close());
  db.bind(cfg,'reports',77,true);
  const ctx={db,cfg,calls,sent,execute:async(_,prompt)=>{calls.push(prompt);return 'yes';},send:async(text,thread)=>{sent.push([text,thread]);return {message_id:5,chat:{id:42},message_thread_id:thread};}};
  ctx.message=(text,n=1,thread=77)=>handle(ctx,{update_id:n,message:{from:{id:42},chat:{type:'private',id:42},message_thread_id:thread,text,date:now/1000}},now);
  ctx.tick=ms=>db.engine.tick(ms,callbacks(ctx));return ctx;
}
test('owner schedule command, replay, edit, pause, resume and history',async t=>{
  const c=fixture(t),e=c.db.engine;
  const a=await c.message('예약 report 내일 오전 9시');assert.match(a,/tg-12-1/);
  assert.equal(await c.message('예약 report 내일 오전 9시'),a);
  assert.match(await c.message('예약 report 매일 09:00',2),/같은 작업/);
  assert.match(await c.message('예약 중지 tg-12-1',3),/정지/);
  assert.match(await c.message('예약 변경 tg-12-1 매일 09:00',4),/정지/);
  assert.match(await c.message('예약 재개 tg-12-4',5),/활성/);
  assert.match(await c.message('/run report',6),/Existing/);
  await c.tick(now+23*3600000);await c.tick(now+23*3600000);
  assert.equal(c.calls.length,1);assert.equal(c.sent.length,1);assert.equal(c.sent[0][1],77);
  assert.match(await c.message('예약 기록 tg-12-4',7),/verified.*sent/);
  assert.match(await c.message('예약 취소 tg-12-4',8),/취소/);assert.equal(e.owns('report'),false);
});
test('stale topic or changed job never executes, never redirects to default',async t=>{
  for(const change of [c=>c.db.bind(c.cfg,'reports',88,true),c=>c.db.attach(c.cfg,77,'new-sid',''),c=>c.cfg.jobs.report='changed']){
    const c=fixture(t);await c.message('예약 report 오늘 11:00');change(c);await c.tick(now+3600000);
    assert.equal(c.calls.length,0);assert.equal(c.db.engine.history('tg-12-1')[0].status,'unknown');
    if(c.cfg.jobs.report!=='changed')assert.equal(c.sent.length,0);
  }
});
test('condition exits after match; CLI success without expected evidence never verifies',async t=>{
  const c=fixture(t);let count=0;c.execute=async()=>++count===1?'no':'yes';
  await c.message('예약 report 오늘 11:00까지 10분마다');await c.tick(now);assert.equal(c.sent.length,0);
  await c.tick(now+600000);await c.tick(now+1200000);assert.equal(count,2);assert.equal(c.sent.length,1);
  assert.equal(c.db.engine.list()[0].state,'completed');
  const bad=fixture(t);bad.execute=async()=> 'CLI completed successfully';await bad.message('예약 report 오늘 11:00');await bad.tick(now+3600000);
  assert.equal(bad.db.engine.list()[0].state,'held');
});
test('receipt bound to a run and independent of CLI text',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'receipt-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const c=fixture(t);c.cfg.automation.report={owner:'bridge',mode:'read',check:'receipt',directory:dir};
  c.execute=async()=>{const runId=c.db.engine.history('tg-12-1')[0].id;writeFileSync(join(dir,runId+'.json'),JSON.stringify({runId,status:'verified'}));return 'not evidence';};
  await c.message('예약 report 오늘 11:00');await c.tick(now+3600000);assert.equal(c.db.engine.history('tg-12-1')[0].status,'verified');
});
test('delivery uncertainty does not repeat work or message',async t=>{
  const c=fixture(t);let posts=0;c.send=async()=>{posts++;throw Error('connection lost');};
  await c.message('예약 report 오늘 11:00');await c.tick(now+3600000);await c.tick(now+7200000);
  assert.equal(posts,1);assert.equal(c.calls.length,1);assert.equal(c.db.engine.history('tg-12-1')[0].notification,'unknown');
});
test('existing jobs cannot be silently adopted and duplicate daily jobs are blocked both ways',async t=>{
  const c=fixture(t);assert.match(await c.message('예약 legacy 매일 09:00'),/소유자/);
  c.db.add('report','11:00','UTC',0);assert.match(await c.message('예약 report 오늘 11:00'),/중복/);
  c.db.remove('report');await c.message('예약 report 오늘 11:00',2);assert.throws(()=>c.db.add('report','11:00','UTC',0),/v2/);
});
test('clock runs with no Telegram poll and drains on stop',async t=>{
  const c=fixture(t);manage(c,'report 1분마다',{now:Date.now()-61000});
  const stop=startClock(c,1000);await stop();assert.equal(c.calls.length,1);
});
test('real CLI with a private disposable home: no bot needed to manage schedules',()=>{
  const home=mkdtempSync(join(tmpdir(),'bridge-cli-')),root=join(home,'.aside-bridge');
  try {
    mkdirSync(root,{mode:0o700});writeFileSync(join(root,'config.json'),JSON.stringify(config()),{mode:0o600});
    const cli=(...args)=>execFileSync(process.execPath,['bridge.mjs','auto',...args],{env:{HOME:home,PATH:process.env.PATH},encoding:'utf8'});
    const text=cli('add','report','매주 금요일 오후 3시');const id=text.split(' ')[0];assert.match(cli('list'),/금요일/);
    assert.match(cli('pause',id),/정지/);assert.match(cli('cancel',id),/취소/);assert.match(cli('list'),/없음/);
  } finally {rmSync(home,{recursive:true,force:true});}
});
test('Korean alias is allowlisted, never guesses a task and can list finished history',async t=>{
  const c=fixture(t);c.cfg.automation.report.alias='주문 확인';
  assert.match(await c.message('예약 내일 오전 9시에 주문 확인해줘'),/tg-12-1/);
  await c.tick(now+23*3600000);
  assert.match(await c.message('예약 전체',2),/종료/);
  assert.match(await c.message('예약 내일 오전 9시에 송금해줘',3),/분명하지/);
  assert.equal(c.calls.length,1);
});
test('bot process: offline due run survives restart, no double work, no double delivery',{skip:process.platform==='win32'},()=>{
  const home=mkdtempSync(join(tmpdir(),'bridge-bot-')),root=join(home,'.aside-bridge');
  try {
    const bin=join(home,'aside'),shim=join(home,'shim.mjs');
    mkdirSync(root,{mode:0o700});writeFileSync(join(root,'config.json'),JSON.stringify({...config(),aside:bin}),{mode:0o600});
    writeFileSync(join(root,'bot.key'),'12:fake',{mode:0o600});
    writeFileSync(bin,'#!/bin/sh\necho run >> "$HOME/started"\necho yes\n',{mode:0o700});
    writeFileSync(shim,`import {appendFileSync,existsSync} from 'node:fs';
      const file=process.env.HOME+'/sent';
      globalThis.fetch=async(url,o)=>{
        if(url.endsWith('/sendMessage')){
          const b=JSON.parse(o.body);appendFileSync(file,b.text+'\\n');
          return {ok:true,json:async()=>({ok:true,result:{chat:{id:b.chat_id},message_id:1}})};
        }
        if(!url.endsWith('/getUpdates'))throw Error('unexpected call');
        await new Promise(r=>setTimeout(r,100));
        if(existsSync(file))process.exit(0);
        return {ok:true,json:async()=>({ok:true,result:[]})};
      };`);
    const cli=(...args)=>execFileSync(process.execPath,['bridge.mjs',...args],{env:{HOME:home,PATH:process.env.PATH,NODE_OPTIONS:'--import='+shim},encoding:'utf8',timeout:6000});
    const id=cli('auto','add','report','내일 18:00까지 10분마다').split(' ')[0];
    cli('bot');cli('bot');
    assert.match(cli('auto','history',id),/verified.*sent/);
    assert.equal(readFileSync(join(home,'started'),'utf8'),'run\n');
    assert.equal(readFileSync(join(home,'sent'),'utf8').match(/결과 확인/g).length,1);
  } finally {rmSync(home,{recursive:true,force:true});}
});
test('explicit rejection retries only delivery; timeout holds original action',async t=>{
  const c=fixture(t);const post=c.send;let count=0;
  c.send=async(...args)=>{if(!count++)throw Object.assign(Error('rejected'),{definitelyRejected:true});return post(...args);};
  await c.message('예약 report 오늘 11:00');await c.tick(now+3600000);await c.tick(now+3660000);
  assert.equal(count,2);assert.equal(c.calls.length,1);assert.equal(c.db.engine.history('tg-12-1')[0].notification,'sent');
  const u=fixture(t);let tries=0;u.execute=async()=>{tries++;throw Error('timeout');};
  await u.message('예약 report 오늘 11:00');await u.tick(now+3600000);await u.tick(now+7200000);
  assert.equal(tries,1);assert.equal(u.db.engine.list()[0].state,'held');assert.equal(u.db.busy(),true);
});
