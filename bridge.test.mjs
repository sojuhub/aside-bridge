import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,writeFileSync,rmSync,statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { candidates, childEnv } from './platform.mjs';
import { sender, connectTopics, tick, windowsPlan, scheduleList, handle, ledger, run, dateKey, plan, telegram } from './bridge.mjs';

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
test('schedule previews are valid shell and reject invalid inputs',{skip:process.platform!=='darwin'},()=>{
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
test('offline CLI: pair, run via Hermes wrapper, suppress duplicate and deliver to paired owner',{skip:process.platform!=='darwin'},t=>{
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
  assert.match(cli('schedule','add','example','09:00','UTC'),/example 09:00 UTC/);
  assert.match(cli('schedule','list'),/example 09:00 UTC/);
  assert.throws(()=>cli('plan','hermes','example','09:00','UTC'),e=>/already has/.test(e.stderr));
  assert.match(cli('schedule','remove','example'),/No built-in/);
  assert.match(cli('daily','example','UTC'),/Already completed/);
  const args=readFileSync(join(dir,'args'),'utf8');assert.match(args,/--host\nlocal/);assert.match(args,/--permission\nguard/);
  assert.equal(args.match(/^exec$/gm).length,1);
  assert.equal(JSON.parse(readFileSync(join(dir,'delivery'),'utf8')).chat_id,42);
});

test('preflight: neither, either or both schedulers, no pairing or writes',{skip:process.platform!=='darwin'},t=>{
  const dir=temp(t);
  for (const names of [[],['hermes'],['paseo'],['hermes','paseo']]) {
    const bin=temp(t);
    for(const tool of ['aside',...names]) writeFileSync(join(bin,tool),'#!/bin/sh\nexit '+(tool==='aside'?0:99)+'\n',{mode:0o700});
    const env={HOME:dir,PATH:bin+':/usr/bin:/bin'};
    execFileSync('/bin/ln',['-s',process.execPath,join(bin,'node')]);
    const out=execFileSync('/bin/bash',['setup.sh','--check'],{env,encoding:'utf8'});
    for(const tool of ['hermes','paseo']) assert.equal(out.includes('plan '+tool+' '),names.includes(tool));
    if(process.platform==='darwin') assert.match(out,/plan mac example 09:00/);
    assert.throws(()=>statSync(join(dir,'.aside-bridge')), {code:'ENOENT'});
  }
});
test('preflight reports both missing requirements without asking for a token',{skip:process.platform!=='darwin'},t=>{
  const env={HOME:temp(t),PATH:'/usr/bin:/bin'};
  assert.throws(()=>execFileSync('/bin/bash',['setup.sh','--check'],{env}),e=>
    e.status===1 && /Required: install Node/.test(e.stdout) && /Required: install the CLI/.test(e.stdout));
});
test('Mac preview: real plist syntax, simulated registration and duplicate refusal',{skip:process.platform!=='darwin'},t=>{
  const dir=temp(t),env={HOME:dir,PATH:'/usr/bin:/bin'};
  const cmd=plan('mac','news','07:05');
  assert.throws(()=>plan('mac','news','07:05','UTC'));
  execFileSync('/bin/bash',['-n'],{input:cmd});
  const stub=join(dir,'stub');
  writeFileSync(stub,'#!/bin/sh\ncase "$1" in bootstrap) touch "$HOME/loaded";; print) test -e "$HOME/loaded";; *) exit 3;; esac\n',{mode:0o700});
  const input=cmd.replaceAll('/bin/launchctl','"$HOME/stub"');
  assert.ok(!input.includes('launchctl'));
  execFileSync('/bin/bash',[],{env,input});
  const plist=join(dir,'Library/LaunchAgents/local.aside-bridge.news.plist');
  const data=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',plist],{encoding:'utf8'}));
  assert.deepEqual(data.StartCalendarInterval,{Hour:7,Minute:5});
  assert.deepEqual(data.ProgramArguments.slice(2),['daily','news','local']);
  assert.throws(()=>execFileSync('/bin/bash',[],{env,input}),e=>/Already present/.test(e.stdout));
});

test('built-in schedules work without Hermes or Paseo; restart never repeats the day',async t=>{
  const path=join(temp(t),'clock.db'),c=fixture(t,path);
  c.db.add('example','09:00','Asia/Seoul',0);
  c.db.add('example','09:00','Asia/Seoul',0);
  assert.equal(scheduleList(c.db),'example 09:00 Asia/Seoul');
  assert.throws(()=>c.db.add('example','09:01','Asia/Seoul'),/already/);
  await tick(c,new Date('2026-01-01T23:59:58Z')); assert.equal(c.calls.length,0);
  await tick(c,new Date('2026-01-02T00:00:10Z')); assert.equal(c.calls.length,1);
  const other=fixture(t,path);
  await tick(other,new Date('2026-01-02T00:01:00Z')); assert.equal(other.calls.length,0);
  await tick(other,new Date('2026-01-03T00:00:01Z')); assert.equal(other.calls.length,1);
  c.db.remove('example'); await tick(other,new Date('2026-01-04T00:00:01Z')); assert.equal(other.calls.length,1);
});
test('no backfill before creation or after a long sleep; reject bad local inputs',async t=>{
  const c=fixture(t);
  c.db.add('example','12:00','UTC',Date.parse('2025-01-01T12:01Z'));
  await tick(c,new Date('2025-01-01T12:02Z'));await tick(c,new Date('2025-01-02T12:10Z'));
  assert.equal(c.calls.length,0);
  assert.throws(()=>c.db.add('example','25:00','UTC'));assert.throws(()=>c.db.add('test','10:00','Nowhere/City'));
});
test('built-in respects unresolved runs and same-day external receipts',async t=>{
  const c=fixture(t);c.db.add('example','12:00','UTC',0);
  c.db.claim('pending');await tick(c,new Date('2025-01-01T12:00Z'));assert.equal(c.calls.length,0);
  c.db.finish('pending','reviewed');await run(c,'example-2025-01-01','external');
  await tick(c,new Date('2025-01-01T12:01Z'));assert.deepEqual(c.calls,['external']);
});
test('Windows paths, provider validation, environment filtering and executable selection',()=>{
  assert.deepEqual(candidates('aside',true),['aside.exe']);
  const env=childEnv('C:\\Users\\user',{USERPROFILE:'profile',APPDATA:'app',SystemRoot:'win',BOT_TOKEN:'not-passed'});
  assert.equal(env.APPDATA,'app');assert.equal(env.USERPROFILE,'profile');assert.ok(!('BOT_TOKEN' in env));
  const values=['news','09:05','UTC','codex','C:\\Program Files\\node.exe',"C:\\O'Brien\\bridge.mjs",'C:\\Example'];
  assert.match(windowsPlan('hermes',...values),/FileMode\]::CreateNew/);
  assert.match(windowsPlan('hermes',...values),/--script aside-bridge-news.py/);
  assert.match(windowsPlan('paseo',...values),/O''''Brien/);
  assert.throws(()=>windowsPlan('paseo','news','09:05','UTC','$(id)'));
});

test('private topic setup verifies three receipts, resumes without duplicate creation and routes messages',async t=>{
  const c=fixture(t),out=[]; let enabled=false,created=0;
  const api=async(method,body)=>{
    if(method==='getMe') return {id:123,has_topics_enabled:enabled};
    if(method==='getWebhookInfo') return {url:''};
    if(method==='setMySettings') { enabled=body.has_topics_enabled; return true; }
    if(method==='createForumTopic') {assert.equal(body.chat_id,42);return {message_thread_id:++created+10};}
    assert.equal(method,'sendMessage');out.push(body.message_thread_id);
    return {message_id:out.length,chat:{id:42},message_thread_id:body.message_thread_id};
  };
  const status=await connectTopics(api,c.cfg,c.db);
  assert.match(status,/alerts: 13 verified/);
  await connectTopics(api,c.cfg,c.db);assert.equal(created,3);assert.deepEqual(out,[11,12,13]);
  c.send=sender(api,c.cfg,c.db);
  await handle(c,update('/run example',{message_thread_id:12}));
  await handle(c,{...update('/run example'),update_id:12});
  await handle(c,{...update('/run example',{message_thread_id:88}),update_id:13});
  c.db.add('example','10:00','UTC',0);await tick(c,new Date('2026-05-01T10:00Z'));
  await c.send('problem','alerts');assert.deepEqual(out.slice(3),[12,11,12,13]);assert.equal(c.calls.length,3);
});
test('uncertain topic creation blocks duplicate and wrong-topic receipt fails closed',async t=>{
  const c=fixture(t);let creates=0;
  const api=async method=>{
    if(method==='getMe')return {id:123,has_topics_enabled:true};
    if(method==='getWebhookInfo')return {};
    if(method==='createForumTopic'){creates++;throw Error('lost');}
    return {message_id:1,chat:{id:42},message_thread_id:77};
  };
  await assert.rejects(connectTopics(api,c.cfg,c.db),/uncertain/);
  await assert.rejects(connectTopics(api,c.cfg,c.db),/Missing tasks/);assert.equal(creates,1);
  await assert.rejects(connectTopics(api,c.cfg,c.db,'bind','tasks','66'),/did not match/);
  await assert.rejects(sender(api,c.cfg,c.db)('message','tasks'),/not verified/);
  assert.match(await connectTopics(api,c.cfg,c.db,'bind','tasks','77'),/77 verified/);
});

import {syncLinks,linkLocal,titleFor} from './continuity.mjs';
import {chooseVoice,downloadVoice} from './voice.mjs';
function conversation(t,path) {
  const c=fixture(t,path);
  Object.assign(c.cfg,{continuity:true,allowAsk:true,shareAnswers:true,account:'test'});
  c.db.bind(c.cfg,'tasks',5,true);
  c.state={session:{id:'example-session',status:'idle',trigger:{type:'user'},permissionMode:'guard',updatedAt:1},answer:'first'};
  c.cli=async (_,args)=>{c.calls.push(args);return args[1]==='list'?{sessions:[c.state.session]}:structuredClone(c.state);};
  return c;
}
const dm=(text,id=10,extra={})=>({...update(text,{message_thread_id:5,...extra}),update_id:id});
test('Telegram starts guarded; desktop replies once; Telegram resumes the same session',async t=>{
  const c=conversation(t);
  await handle(c,dm('hello'));
  assert.deepEqual(c.calls[0].slice(0,3),['exec','--permission','guard']);
  c.state.answer='desktop';c.state.session.updatedAt=2;
  await syncLinks(c);await syncLinks(c);
  assert.deepEqual(c.messages,['first','desktop']);
  await handle(c,dm('next',11));
  assert.deepEqual(c.calls.at(-1).slice(0,3),['session','resume','example-session']);
  const n=c.calls.length;await handle(c,dm('next',11));assert.equal(c.calls.length,n);
  await handle(c,dm('/unlink',12));assert.equal(c.db.links(c.cfg).length,0);
});
test('link does not export history or permit private or privileged sessions',async t=>{
  const c=conversation(t);
  for(const bad of [{incognito:true},{ephemeral:true},{permissionMode:'full-access'},{trigger:{type:'routine'}},{status:'running'}]){
    const old=c.state.session;c.state.session={...old,...bad};
    await assert.rejects(linkLocal(c,'example-session',5));c.state.session=old;
  }
  await linkLocal(c,'example-session',5);await syncLinks(c);assert.deepEqual(c.messages,[]);
  assert.equal(c.db.links({...c.cfg,account:'another'}).length,0);
  c.state.session.status='running';assert.match(await handle(c,dm('amend')),/Nothing submitted/);
  assert.equal(c.calls.some(a=>a.includes('resume')),false);
});
test('pending result survives listener restart without replay',async t=>{
  const file=join(temp(t),'state.db'), c=conversation(t,file);
  c.state.session.status='running';c.state.answer=null;
  await handle(c,dm('long'));assert.equal(c.db.busy(),true);
  assert.match(await handle(c,dm('wait',12)),/Busy/);
  const after=conversation(t,file);after.cfg.shareAnswers=false;
  await syncLinks(after);await syncLinks(after);
  assert.equal(after.db.busy(),false);assert.deepEqual(after.messages,['Answer ready in Aside.']);
  assert.equal(after.calls.some(a=>a[0]==='exec'),false);
});
test('new conversation topic has a verified receipt and does not duplicate',async t=>{
  const c=conversation(t);let creates=0;
  c.api=async method=>method==='createForumTopic'?{message_thread_id:100+(++creates)}:{message_id:1,chat:{id:42},message_thread_id:101};
  await handle(c,dm('/new'));await handle(c,dm('/new'));
  assert.equal(creates,1);assert.ok(c.db.topics(c.cfg).find(r=>r.thread===101).verified);
  assert.match(titleFor('password: should not appear'),/Aside$/);
});
test('voice preview: owner + verified thread only, confirm once or replace',async t=>{
  const c=conversation(t);c.cfg.voice={engine:'native'};let count=0;
  c.transcribe=async()=>{count++;return 'sample request';};
  const note=dm(undefined,50,{voice:{file_id:'x'}});
  for(const extra of [{from:{id:99}},{message_thread_id:7},{forward_origin:{}},{date:1}])await handle(c,{...note,message:{...note.message,...extra}});
  assert.equal(count,0);await handle(c,note);assert.equal(c.calls.length,0);assert.match(c.messages[0],/sample request/);
  await handle(c,dm('/confirm',51));assert.equal(c.calls[0].at(-1),'sample request');
  assert.match(await handle(c,dm('/confirm',52)),/No active/);
  await handle(c,{...note,update_id:53});await handle(c,dm('corrected',54));assert.equal(c.calls.at(-1).at(-1),'corrected');
  assert.match(await handle(c,dm('/confirm',55)),/No active/);
});
test('speech fallback never downloads a model; block remote file paths',async()=>{
  assert.equal(await chooseVoice({decoder:null,langs:['en-US']},()=>assert.fail()),undefined);
  assert.deepEqual(await chooseVoice({decoder:'native',langs:['en-US']},async()=>'en-us'),{engine:'native',lang:'en-US'});
  await assert.rejects(downloadVoice('dummy','https://example.com/voice.ogg',()=>assert.fail()));
  const data=await downloadVoice('dummy','voice/file_1.oga',async(_,opts)=>{assert.equal(opts.redirect,'error');return new Response('OggS');});
  assert.equal(data.toString(),'OggS');
});
test('scheduler handoffs are previews, never an Aside routine',()=>{
  for(const owner of ['systemd','codex']){
    const text=plan(owner,'example','09:00','UTC');assert.match(text,/preview only/);assert.match(text,/daily/);assert.doesNotMatch(text,/routine/i);
    assert.throws(()=>plan(owner,'../invalid','09:00','UTC'));
  }
});
