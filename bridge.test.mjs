import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,writeFileSync,rmSync,statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handle, ledger, run, dateKey, plan, telegram } from './bridge.mjs';

function fixture(t,path=':memory:') {
  const db=ledger(path); t.after(()=>db.close());
  const cfg={owner:42,bot:123,jobs:{example:'Read the heading'}};
  const calls=[],messages=[];
  return {cfg,db,calls,messages,execute:async(_,p)=>{calls.push(p);return 'example answer';},
    send:async text=>{messages.push(text);return {message_id:3};}};
}
function update(text,opts={}) {
  return {update_id:11,message:{from:{id:42},chat:{type:'private',id:42},date:Math.floor(Date.now()/1000),text,...opts}};
}
function temp(t) {
  const dir=mkdtempSync(join(tmpdir(),'bridge-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true})); return dir;
}
test('only fresh direct owner messages can request work',async t=>{
  const c=fixture(t);
  for(const opts of [{from:{id:43}},{chat:{type:'group',id:42}},{chat:{id:43,type:'private'}},{forward_origin:{}},{via_bot:{}},{date:1}])
    await handle(c,update('/run example',opts));
  await handle(c,update('/ask open a page'));
  await assert.rejects(handle(c,update('/run constructor')));
  assert.deepEqual(c.calls,[]); assert.deepEqual(c.messages,[]);
});
test('default reply omits answer; duplicate Telegram update survives restart',async t=>{
  const path=join(temp(t),'db'); const c=fixture(t,path);
  await handle(c,update('/run example'));
  assert.deepEqual(c.calls,['Read the heading']);assert.doesNotMatch(c.messages[0],/example answer/);
  const other=fixture(t,path); await handle(other,update('/run example'));
  assert.equal(other.calls.length,0);
});
test('opt-in ask and answer work together',async t=>{
  const c=fixture(t);c.cfg.allowAsk=c.cfg.shareAnswers=true;
  await handle(c,update('/ask summarize'));
  assert.deepEqual(c.calls,['summarize']);assert.match(c.messages[0],/example answer/);
});
test('two connections cannot start overlapping tasks; unknown holds until manual review',async t=>{
  const path=join(temp(t),'db'),a=fixture(t,path),b=fixture(t,path);
  a.execute=async()=>{throw Error('timeout');};
  await assert.rejects(run(a,'first','task'),/Unresolved/);
  await assert.rejects(run(b,'second','task'),/Busy/);
  b.db.finish('first','reviewed');await assert.rejects(run(b,'first','task'));
  await run(b,'second','task');assert.equal(b.calls.length,1);
});
test('missing delivery receipt never repeats the browser task',async t=>{
  const c=fixture(t); c.send=async()=>({});
  await assert.rejects(run(c,'one','task'),/Delivery unknown/);
  await assert.rejects(run(c,'one','task'));assert.equal(c.calls.length,1);
  assert.equal(c.db.latest().state,'delivery-unknown');
});
test('calendar-day keys respect time zones and repeated DST hour',()=>{
  const key=iso=>dateKey('news','America/Vancouver',new Date(iso));
  assert.equal(key('2025-11-02T06:59:00Z'),'news-2025-11-01');
  assert.equal(key('2025-11-02T08:30:00Z'),key('2025-11-02T09:30:00Z'));
});
test('schedule previews are valid shell and reject invalid inputs',()=>{
  for(const name of ['hermes','paseo']) {
    const cmd=plan(name,'news','09:05','Asia/Seoul','codex');
    execFileSync('/bin/bash',['-n'],{input:cmd});
    assert.match(cmd,/5 9 \* \* \*/);assert.match(cmd,/Asia\/Seoul/);
    assert.match(cmd,name==='hermes'?/--no-agent/:/schedule create/);
  }
  assert.throws(()=>plan('hermes','news;whoami','09:00','UTC'));
  assert.throws(()=>plan('hermes','news','24:00','UTC'));
  assert.throws(()=>plan('paseo','news','12:00','UTC','$(id)'));
});
test('transport failures do not disclose the request URL',async()=>{
  const api=telegram('dummy',async url=>{throw Error(url);});
  await assert.rejects(api('getMe'),e=>!e.message.includes('dummy'));
});
test('offline CLI: pair, run via Hermes wrapper, suppress duplicate and deliver to paired owner',t=>{
  const dir=temp(t),shim=join(dir,'telegram.mjs'),bin=join(dir,'aside');
  writeFileSync(shim,`import {appendFileSync} from 'node:fs';
    let nonce; const log=console.log;
    console.log=(...args)=>{nonce=String(args[0]).split('?start=')[1];if(!nonce)log(...args);};
    globalThis.fetch=async(url,opts)=>{
      const method=url.split('/').pop(),body=JSON.parse(opts.body);
      if(method==='sendMessage')appendFileSync(process.env.HOME+'/delivery',JSON.stringify(body)+'\\n');
      const result={getMe:{id:123,username:'fake'},getWebhookInfo:{},getUpdates:[{update_id:1,message:{chat:{id:42,type:'private'},from:{id:42},text:'/start '+nonce}}],sendMessage:{message_id:12}}[method];
      return {ok:true,json:async()=>({ok:true,result})};
    };`);
  writeFileSync(bin,'#!/bin/sh\nif [ "$1" = exec ]; then printf "%s\\n" "$@" >> "$HOME/args"; echo response; fi\n',{mode:0o700});
  writeFileSync(join(dir,'hermes'),'#!/bin/bash\nif [ "$2" = create ]; then bash "$HOME/.hermes/scripts/aside-bridge-example.sh"; fi\n',{mode:0o700});
  const env={HOME:dir,PATH:dir+':/usr/bin:/bin',NODE_OPTIONS:`--import=${shim}`};
  const cli=(...args)=>execFileSync(process.execPath,['bridge.mjs',...args],{env,input:'123:test',encoding:'utf8'});
  assert.match(cli('setup',bin,'u0'),/Paired/);
  assert.equal(statSync(join(dir,'.aside-bridge/config.json')).mode&0o777,0o600);
  assert.equal(statSync(join(dir,'.aside-bridge/bot.key')).mode&0o777,0o600);
  assert.doesNotMatch(readFileSync(join(dir,'.aside-bridge/config.json'),'utf8'),/123:test/);
  execFileSync('/bin/bash',[],{env,input:cli('plan','hermes','example','09:00','UTC')});
  assert.match(cli('daily','example','UTC'),/Already completed/);
  const args=readFileSync(join(dir,'args'),'utf8');assert.match(args,/--host\nlocal/);assert.match(args,/--permission\nguard/);
  assert.equal(args.match(/^exec$/gm).length,1);
  assert.equal(JSON.parse(readFileSync(join(dir,'delivery'),'utf8')).chat_id,42);
});
