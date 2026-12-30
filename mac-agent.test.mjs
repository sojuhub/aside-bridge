import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macAgent } from './mac-agent.mjs';

const label='local.aside-bridge.listener.mac';
const suite=(name,fn)=>test(name,{skip:process.platform!=='darwin'},fn);
function fixture(t) {
  const home=mkdtempSync(join(tmpdir(),`agent & <'\"> `)); t.after(()=>rmSync(home,{recursive:true,force:true}));
  const uid=process.getuid(), root=join(home,'.aside-bridge'), lib=join(home,'Library'), agents=join(lib,'LaunchAgents');
  for(const d of [root,lib,agents]) mkdirSync(d,{mode:0o700});
  const privateWrite=(p,data)=>writeFileSync(p,data,{mode:0o600});
  const config=join(root,'config.json'), key=join(root,'bot.key'), cli=join(home,'fake aside'), bridge=join(home,'bridge.mjs');
  privateWrite(bridge,'throw Error("Never run a listener during tests")');
  privateWrite(cli,'#!/bin/sh\ntest "$1" = --version\n'); chmodSync(cli,0o700);
  privateWrite(config,JSON.stringify({aside:cli,account:'u0',jobs:{},bot:123,owner:456})); privateWrite(key,'123:fixture');
  const file=join(agents,label+'.plist'), owner=join(root,'mac-agent.owner.json');
  const env={loaded:null,ps:'',bootout:true,bootstrap:true,query:true,calls:[]};
  const ok=(stdout='')=>({status:0,stdout,stderr:''});
  const fail=stderr=>({status:1,stdout:'',stderr});
  const run=(path,args,input)=>{
    if(path==='/bin/launchctl') {
      env.calls.push([...args]); const [op,target,p]=args;
      if(op==='print') return !env.query?fail('Permission denied'):target===`gui/${uid}`?ok():env.loaded===null?fail('Could not find service'):ok(`\tpath = ${env.loaded}\n\tstate = running\n`);
      if(op==='bootstrap' && env.bootstrap) {env.loaded=p;return ok();}
      if(op==='bootout' && env.bootout) {env.loaded=null;return ok();}
      return fail('mock error');
    }
    if(path==='/bin/ps') return ok(env.ps);
    assert.ok(['/usr/bin/plutil',process.execPath,cli].includes(path));
    if(path===process.execPath) assert.ok(args.includes('-e') && !args.includes(bridge));
    return spawnSync(path,args,{input,encoding:'utf8',env:{HOME:home,PATH:'/usr/bin:/bin'}});
  };
  const go=(...args)=>macAgent(args,{home,uid,platform:'darwin',bridge,run});
  const writes=()=>env.calls.filter(a=>a[0]!=='print').map(a=>a[0]);
  return {home,go,writes,env,root,agents,owner,file,config,key,cli,bridge,privateWrite};
}
suite('preview is offline and parsed by real plutil; login, restart, PATH and logs',t=>{
  const f=fixture(t); rmSync(f.config); const text=f.go('preview');
  const parsed=spawnSync('/usr/bin/plutil',['-convert','json','-o','-','--','-'],{input:text,encoding:'utf8'}); assert.equal(parsed.status,0);
  const p=JSON.parse(parsed.stdout); assert.deepEqual(p.ProgramArguments,[process.execPath,f.bridge,'bot']);
  assert.equal(p.KeepAlive,true); assert.equal(p.RunAtLoad,true); assert.equal(p.Umask,63); assert.ok(p.ThrottleInterval>=10);
  assert.equal(p.StandardErrorPath,join(f.root,'logs/listener.err.log')); assert.equal(p.EnvironmentVariables.HOME,f.home);
  assert.ok(p.EnvironmentVariables.PATH.split(':').every(d=>d.startsWith('/'))); assert.equal(f.env.calls.length,0); assert.ok(!existsSync(f.owner)&&!existsSync(f.file));
});
suite('verified lifecycle; no duplicate load; keep credentials, state and logs',t=>{
  const f=fixture(t); assert.match(f.go('status'),/Not installed/); assert.match(f.go('install'),/loaded/);
  for(const p of [f.file,f.owner]) assert.equal(lstatSync(p).mode&0o777,0o600);
  assert.match(f.go('status'),/running/); assert.throws(()=>f.go('install'),/Existing installation/);
  const log=join(f.root,'logs/listener.err.log'); f.privateWrite(log,'keep'); f.privateWrite(join(f.root,'state.db'),'keep');
  assert.match(f.go('uninstall'),/retained/); assert.ok(!existsSync(f.file)&&!existsSync(f.owner));
  assert.ok([f.config,f.key,log,join(f.root,'state.db')].every(existsSync)); assert.match(f.go('uninstall'),/Not installed/); assert.deepEqual(f.writes(),['bootstrap','bootout']);
});
suite('foreign, edited, redirected, and unknown service ownership is fail-closed',t=>{
  const f=fixture(t); f.privateWrite(f.file,'foreign'); assert.throws(()=>f.go('install')); assert.throws(()=>f.go('uninstall')); assert.equal(readFileSync(f.file,'utf8'),'foreign'); rmSync(f.file);
  f.env.loaded='/elsewhere/foreign.plist'; assert.throws(()=>f.go('install')); assert.throws(()=>f.go('uninstall')); f.env.loaded=null;
  f.env.query=false; assert.throws(()=>f.go('install'),/Cannot verify/); f.env.query=true;
  f.go('install'); f.env.loaded='/other/owner'; assert.throws(()=>f.go('uninstall'),/Foreign/); f.env.loaded=f.file;
  f.privateWrite(f.file,'modified'); assert.throws(()=>f.go('uninstall'),/modified/); assert.deepEqual(f.writes(),['bootstrap']);
});
suite('reject active and dormant duplicate receivers without stopping either',t=>{
  const f=fixture(t); f.env.ps=`/opt/bin/node ${f.bridge} bot`; assert.throws(()=>f.go('install'),/receiver/); f.env.ps='';
  const other=join(f.agents,'other.plist'); f.privateWrite(other,f.go('preview').replace(label,'other'));
  assert.throws(()=>f.go('install'),/may own/); assert.deepEqual(f.writes(),[]); assert.ok(existsSync(other));
});
suite('reject unsafe files, invalid configuration and nonfunctional CLI',t=>{
  const f=fixture(t); chmodSync(f.config,0o644); assert.throws(()=>f.go('install'),/unsafe/); chmodSync(f.config,0o600);
  const original=readFileSync(f.config); f.privateWrite(f.config,'{}'); assert.throws(()=>f.go('install'),/Invalid/); f.privateWrite(f.config,original);
  f.privateWrite(f.cli,'#!/bin/sh\nexit 2\n'); assert.throws(()=>f.go('install'),/version check/);
  rmSync(f.key); symlinkSync(f.config,f.key); assert.throws(()=>f.go('install'),/unsafe/); assert.deepEqual(f.writes(),[]);
});
suite('failed bootstrap keeps inspectable ownership; failed bootout keeps evidence',t=>{
  const f=fixture(t); f.env.bootstrap=false; assert.throws(()=>f.go('install'),/unconfirmed/); assert.match(f.go('status'),/not loaded/); f.go('uninstall');
  f.env.bootstrap=true; f.go('install'); f.env.bootout=false; assert.throws(()=>f.go('uninstall'),/retained/); assert.ok(existsSync(f.file)&&existsSync(f.owner));
});
test('reject invalid invocation and unsupported platform before any process or file access',()=>{
  assert.throws(()=>macAgent(['install','force']),/Usage/); assert.throws(()=>macAgent(['preview'],{platform:'linux'}),/macOS/);
});
