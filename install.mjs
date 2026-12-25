import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { existsSync, readFileSync, writeFileSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findTool } from './platform.mjs';

import {probeVoice,chooseVoice} from './voice.mjs';

const file=fileURLToPath(new URL('./bridge.mjs',import.meta.url));
const state=join(homedir(),'.aside-bridge');
const checkOnly=process.argv[2]==='--check';
function invoke(args,input) {
  const child=spawnSync(process.execPath,[file,...args],{
    stdio:input===undefined?'inherit':['pipe','inherit','inherit'],input
  });
  if(child.status!==0) throw Error('Bridge did not finish. Inspect the message above before retrying.');
}
async function prompt(label,hidden=false) {
  const output=hidden ? new Writable({write(_chunk,_encoding,cb){cb();}}) : process.stdout;
  const rl=createInterface({input:process.stdin,output,terminal:true,historySize:0});
  rl.on('SIGINT',()=>{rl.close();process.exit(130);});
  try {
    process.stdout.write(label);
    return (await rl.question('')).trim();
  } finally { rl.close(); if(hidden) process.stdout.write('\n'); }
}
async function start(){
  if(process.argv.length>2 && (!checkOnly || process.argv.length!==3)) throw Error('Usage: node install.mjs [--check]');
  console.log('Aside Bridge | '+process.platform+' | Node '+process.versions.node);
  const [major,minor]=process.versions.node.split('.').map(Number);
  try {
    if(major<22 || (major===22 && minor<13)) throw Error();
    const { DatabaseSync }=await import('node:sqlite'); new DatabaseSync(':memory:').close();
  } catch {throw Error('Install Node.js 24 LTS with SQLite: https://nodejs.org/en/download');}
  if(!['darwin','win32'].includes(process.platform)) throw Error('A local Aside desktop on Windows or macOS is required. Run this there, not in WSL or Linux.');
  invoke(['schedulers']);
  const info=await probeVoice();
  console.log('Local voice: installed offline languages: '+(info.langs.join(', ')||'none detected')+
    '; whisper-cli: '+(info.whisper?'found':'not found')+'; Ogg decoder: '+(info.decoder||'missing; install FFmpeg to use voice'));
  const aside=findTool('aside');
  if(!aside || spawnSync(aside,['--version'],{timeout:8000,stdio:'ignore'}).status!==0)
    throw Error('Install the local Aside CLI in Settings > Developers, reopen your terminal, then rerun this check.');
  const configured=existsSync(join(state,'config.json')), keyed=existsSync(join(state,'bot.key'));
  if(configured!==keyed) throw Error('Partial setup. Inspect the state directory privately. Do not overwrite it.');
  console.log('Local CLI found. '+(configured?'Already paired on disk.':'Not paired yet.')+' Browser login not tested.');
  if(checkOnly) return;
  if(!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Use a private interactive terminal. Do not enter a token in chat.');
  if(!configured) {
    console.log('Use a NEW dedicated bot. Never share its token or pairing link with an agent.');
    console.log('In https://t.me/BotFather send /newbot, then enter a display name and a unique username.');
    console.log('Suggestions: My Aside Desk / my_aside_'+randomBytes(4).toString('hex')+'_bot');
    if(/^y$/i.test(await prompt('Open official BotFather with /newbot drafted? [y/N] '))) {
      const url='https://t.me/BotFather?text=%2Fnewbot';
      if(process.platform==='darwin') spawnSync('/usr/bin/open',[url]);
      else spawnSync(join(process.env.SystemRoot,'System32','rundll32.exe'),['url.dll,FileProtocolHandler',url]);
    }
    console.log('Check your local account with aside account list. Use a dedicated low-risk profile.');
    const account=await prompt('Aside account (e.g. u0): ');
    if(!/^[\w:.-]+$/.test(account)) throw Error('Invalid account.');
    const token=await prompt('Bot token (hidden): ',true);
    invoke(['setup',aside,account],token);
  }
  invoke(['doctor']);
  console.log('Private topics: Direct tasks, Scheduled reports, Action needed. Each new topic receives a test notice.');
  const opt=await prompt(configured?'Set up or resume these topics on your dedicated bot? [y/N] ':'Enable and connect these three private topics? [Y/n] ');
  if(/^y$/i.test(opt) || (!configured && opt==='')) invoke(['topics','setup']);
  console.log('Optional conversations: a verified task topic can resume the same guarded Aside session. Plain messages can trigger browser actions. Bot chats are not end-to-end encrypted.');
  if(/^y$/i.test(await prompt('Enable conversations and free-form requests? [y/N] '))) {
    const path=join(state,'config.json');
    const original=readFileSync(path,'utf8'), config=JSON.parse(original);
    config.continuity=true; config.allowAsk=true;
    if(config.shareAnswers!==true)config.shareAnswers=/^y$/i.test(await prompt('Send full replies, including new desktop replies in linked conversations, to Telegram? [y/N] '));
    if(config.syncTitles!==true)config.syncTitles=/^y$/i.test(await prompt('Copy short versions of session titles to Telegram? Titles may contain private information. [y/N] '));
    if(!config.voice && info.decoder && (info.langs.length || info.whisper)) {
      console.log('Optional voice: recognize locally, return a Telegram transcript, then wait for /confirm.');
      config.voice=await chooseVoice(info,prompt);
    }
    if(readFileSync(path,'utf8')!==original || !statSync(path).isFile())throw Error('Settings changed. Review locally.');
    const temp=path+'.'+randomBytes(8).toString('hex');
    writeFileSync(temp,JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600});renameSync(temp,path);
    console.log('Use a verified Direct tasks topic. /new opens another private topic. /session shows the link. Restart the existing listener once.');
  }
  console.log('The optional test visits example.com via Aside and sends a completion notice. Model usage may cost credits.');
  if(!configured && (await prompt('Run this example now? [y/N] ')).toLowerCase()==='y') {
    invoke(['run','example']);
    console.log('CLI completed; Telegram accepted the notice. Check the page heading in Aside and your DM.');
  }
  console.log('Use /jobs then /run example in Telegram. Keep one listener open for DMs and built-in schedules.');
  if((await prompt('Start the listener here? Skip if another copy is running. [y/N] ')).toLowerCase()==='y') invoke(['bot']);
  else console.log('Start later: node bridge.mjs bot');
}
start().catch(e=>{console.error(e.message);process.exitCode=1;});
