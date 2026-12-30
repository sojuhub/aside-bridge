import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(import.meta.url);
const label = 'local.aside-bridge.listener.mac';
const usage = 'Usage: node mac-agent.mjs preview|install|status|uninstall';
const check = (ok, error) => { if (!ok) throw Error(error); };
const stat = p => lstatSync(p, {throwIfNoEntry:false});
const hash = data => createHash('sha256').update(data).digest('hex');
const xml = s => {
  check(!/[\x00-\x1f\ufffe\uffff]/u.test(s), 'Unsupported character in path.');
  return s.replace(/[<>&'\"]/g, c => ({'<':'&lt;', '>':'&gt;', '&':'&amp;', "'":'&apos;', '"':'&quot;'})[c]);
};
const string = s => `<string>${xml(s)}</string>`;
function render(node, bridge, home, logs) {
  const dirs = [dirname(node), join(home,'.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  check(!dirs.some(d => d.includes(':')), 'Unsupported colon in PATH directory.');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>
<key>Label</key>${string(label)}
<key>ProgramArguments</key><array>${[node, bridge, 'bot'].map(string).join('')}</array>
<key>WorkingDirectory</key>${string(dirname(bridge))}
<key>EnvironmentVariables</key><dict><key>HOME</key>${string(home)}<key>PATH</key>${string([...new Set(dirs)].join(':'))}</dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer>
<key>Umask</key><integer>63</integer><key>StandardOutPath</key>${string(join(logs,'listener.out.log'))}
<key>StandardErrorPath</key>${string(join(logs,'listener.err.log'))}
</dict></plist>\n`;
}
const runSystem = (file,args,input) => spawnSync(file,args,{encoding:'utf8',input,timeout:10000,maxBuffer:8*1024*1024});
const receiver = text => /(?:^|[\s/'"])bridge\.mjs['"]?\s+['"]?bot(?:['"\s;]|$)/m.test(text);
function publish(p, data) {
  const temp = `${p}.${randomUUID()}.tmp`;
  writeFileSync(temp,data,{mode:0o600,flag:'wx'});
  try { linkSync(temp,p); } finally { unlinkSync(temp); }
}
export function macAgent(args,{platform=process.platform, home=homedir(), uid=process.getuid?.(), node=process.execPath,
  bridge=join(dirname(source),'bridge.mjs'), run=runSystem}={}) {
  const [op]=args;
  check(args.length===1 && ['preview','status','install','uninstall'].includes(op),usage);
  check(platform==='darwin' && Number.isInteger(uid) && uid>0,'Requires a logged-in macOS user. Do not use sudo.');
  check([node,home,bridge].every(isAbsolute),'Absolute paths required.');
  const root=join(home,'.aside-bridge'), lib=join(home,'Library'), agents=join(lib,'LaunchAgents');
  const file=join(agents,label+'.plist'), receipt=join(root,'mac-agent.owner.json'), logs=join(root,'logs');
  const domain=`gui/${uid}`, service=domain+'/'+label, ctl=(...a)=>run('/bin/launchctl',a);
  const privateFile=p=>{ const s=stat(p); check(s?.isFile() && s.uid===uid && !(s.mode&0o077) && s.nlink===1,'Missing or unsafe private file: '+p); return s; };
  const directory=(p,privateDir=false)=>{ const s=stat(p); check(s?.isDirectory() && s.uid===uid && !(s.mode&(privateDir?0o077:0o022)),'Missing or unsafe directory: '+p); };
  const live=()=>{
    const r=ctl('print',service);
    if(r.status===0) return r.stdout;
    check(r.status!==null && /Could not find service/i.test(r.stderr||'') && ctl('print',domain).status===0,'Cannot verify user launchd service.'); return null;
  };
  const owned=()=>{
    privateFile(receipt); privateFile(file);
    let owner; try { owner=JSON.parse(readFileSync(receipt,'utf8')); } catch {}
    check(owner?.bridge===bridge && owner.digest===hash(readFileSync(file)), 'Foreign or modified installation; nothing changed.');
  };
  const matches=info=>info.split('\n').some(line=>line.trim()==='path = '+file);
  if(op==='preview') return render(node,bridge,home,logs);
  directory(home); directory(lib); if(stat(agents)) directory(agents);
  if(stat(root)) directory(root,true);
  if(op==='status') {
    const info=live();
    if(!stat(receipt) && !stat(file) && info===null) return 'Not installed.';
    owned(); check(info===null || matches(info),'Conflicting loaded service.');
    return info===null?'Owned plist; not loaded.':`Owned; loaded (${info.match(/^\s*state = ([\w -]+)$/m)?.[1] || 'state unknown'}).`;
  }
  if(op==='uninstall' && !stat(root) && !stat(file) && live()===null) return 'Not installed.';
  directory(root,true);
  const lock=join(root,'mac-agent.operation.lock'); mkdirSync(lock,{mode:0o700});
  try {
    const info=live();
    if(op==='uninstall') {
      if(!stat(receipt) && !stat(file) && info===null) return 'Not installed.';
      owned(); if(info!==null) {
        check(matches(info),'Foreign loaded service; not stopping it.');
        const r=ctl('bootout',service); check(r.status===0 && live()===null,'Unload unconfirmed; files retained.');
      }
      owned(); unlinkSync(file); unlinkSync(receipt); return 'Uninstalled. Config, key, state and logs retained.';
    }
    check(!stat(receipt) && !stat(file) && info===null,'Existing installation or service; inspect status first.');
    const cfgFile=join(root,'config.json'); privateFile(cfgFile);
    check(privateFile(join(root,'bot.key')).size>0,'Empty bot.key.');
    let cfg; try { cfg=JSON.parse(readFileSync(cfgFile,'utf8')); } catch {}
    check(cfg && [cfg.bot,cfg.owner].every(x=>Number.isSafeInteger(x)&&x>0) && typeof cfg.aside==='string' && isAbsolute(cfg.aside) &&
      typeof cfg.account==='string' && /^[\w:.-]+$/.test(cfg.account) && cfg.jobs && typeof cfg.jobs==='object' && !Array.isArray(cfg.jobs),'Invalid bridge config.');
    for(const p of [node,cfg.aside]) { check(statSync(p).isFile(),'Missing executable.'); accessSync(p,constants.X_OK); }
    check(statSync(bridge).isFile(),'Missing bridge.mjs.');
    check(run(node,['--input-type=module','-e',"import {DatabaseSync} from 'node:sqlite'; new DatabaseSync(':memory:').close()"]).status===0,'Node with SQLite is required.');
    check(run(cfg.aside,['--version']).status===0,'Configured Aside CLI failed its version check.');
    const ps=run('/bin/ps',['-ww','-U',String(uid),'-o','command=']);
    check(ps.status===0 && !receiver(ps.stdout),'Existing receiver or process list unavailable.');
    if(stat(agents)) for(const f of readdirSync(agents).filter(x=>x.endsWith('.plist'))) {
      const r=run('/usr/bin/plutil',['-convert','json','-o','-','--',join(agents,f)]);
      check(r.status===0,'Cannot inspect existing LaunchAgent: '+f);
      const other=JSON.parse(r.stdout); const argv=other.ProgramArguments || [];
      check(other.Label!==label && Array.isArray(argv) && !receiver([other.Program,...argv].join(' ')),'Existing LaunchAgent may own this receiver: '+f);
    }
    const body=render(node,bridge,home,logs);
    check(run('/usr/bin/plutil',['-lint','--','-'],body).status===0,'Invalid plist.');
    if(!stat(agents)) mkdirSync(agents,{mode:0o700});
    if(!stat(logs)) mkdirSync(logs,{mode:0o700}); directory(logs,true);
    for(const name of ['listener.out.log','listener.err.log']) if(stat(join(logs,name))) privateFile(join(logs,name));
    publish(file,body);
    try { publish(receipt,JSON.stringify({bridge,digest:hash(body)})); } catch(e) { if(hash(readFileSync(file))===hash(body)) unlinkSync(file); throw e; }
    const r=ctl('bootstrap',domain,file);
    check(r.status===0 && matches(live() || ''),'Bootstrap unconfirmed. Owned files retained; use status, then uninstall before retrying.');
    return 'Installed and loaded. Use status to check the listener.';
  } finally { rmdirSync(lock); }
}
if(process.argv[1] && resolve(process.argv[1])===source) {
  try { console.log(macAgent(process.argv.slice(2))); } catch(e) { console.error(e.message); process.exitCode=1; }
}
