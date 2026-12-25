import {execFile,spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir,homedir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm,writeFile,stat} from 'node:fs/promises';
import {findTool,childEnv,windows} from './platform.mjs';

const limit=12*1024*1024;
const swift=fileURLToPath(new URL('speech.swift',import.meta.url));
const language=/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
const ps=`$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;Add-Type -AssemblyName System.Speech;
$r=[System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers();
if(!$env:BRIDGE_AUDIO){[Console]::Write(($r | ForEach-Object {$_.Culture.Name}) -join ',');exit}
$i=$r|Where-Object {$_.Culture.Name -eq $env:BRIDGE_LANG}|Select-Object -First 1;if(!$i){exit 2}
$s=New-Object System.Speech.Recognition.SpeechRecognitionEngine($i);try{
$s.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar));$s.SetInputToWaveFile($env:BRIDGE_AUDIO);
while($null -ne ($v=$s.Recognize())){[Console]::WriteLine($v.Text)}}finally{$s.Dispose()}`;
async function local(bin,args,extra={},timeout=90000) {
  if(!bin || !isAbsolute(bin) || /\.(bat|cmd)$/i.test(bin))throw Error('Executable unavailable');
  const {stdout}=await promisify(execFile)(bin,args,{timeout,windowsHide:true,env:{...childEnv(homedir()),...extra},maxBuffer:512*1024});
  return stdout.trim();
}
async function native(lang,file) {
  if(windows)return local(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',ps],file?{BRIDGE_AUDIO:file,BRIDGE_LANG:lang}:{},file?90000:15000);
  if(process.platform!=='darwin')return '';
  return local('/usr/bin/swift',[swift,...(file?[lang,file]:[])],{},file?90000:30000);
}
function systemOgg() {
  if(process.platform!=='darwin')return false;
  const r=spawnSync('/usr/bin/afconvert',['-hf'],{encoding:'utf8',timeout:5000});
  return /'Oggf'[^\n]*\n[^\n]*'opus'/.test((r.stdout||'')+(r.stderr||''));
}
export async function probeVoice() {
  const decoder=systemOgg()?'macOS':findTool('ffmpeg')?'FFmpeg':null, whisper=findTool('whisper-cli');
  const langs=(await native().catch(()=>'' )).split(',').filter(x=>language.test(x));
  return {decoder,whisper:!!whisper,langs};
}
export async function chooseVoice(info,ask) {
  if(!info.decoder)return;
  if(info.langs.length){
    const value=await ask('Use installed offline speech? Type an exact language ('+info.langs.join(', ')+') or Enter to skip: ');
    const lang=info.langs.find(l=>l.toLowerCase()===value.toLowerCase());
    if(lang)return {engine:'native',lang};
  }
  if(info.whisper){
    const model=await ask('Optional whisper-cli: absolute path to an existing local model, or Enter to skip: ');
    if(isAbsolute(model) && (await stat(model).catch(()=>null))?.isFile())return {engine:'whisper',model};
  }
}
export async function downloadVoice(token,path,request=fetch) {
  if(!/^voice\/[\w.-]+\.(ogg|oga|opus)$/i.test(path))throw Error('Unsupported voice path');
  const r=await request(`https://api.telegram.org/file/bot${token}/${path}`,{redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!r.ok || Number(r.headers.get('content-length'))>limit)throw Error('Voice unavailable');
  const chunks=[];let n=0;
  for await(const part of r.body){n+=part.length;if(n>limit)throw Error('Voice too large');chunks.push(part);}
  const data=Buffer.concat(chunks);
  if(data.toString('ascii',0,4)!=='OggS')throw Error('Invalid audio');
  return data;
}
export async function transcribe(ctx,voice) {
  const cfg=ctx.cfg.voice;
  if(!voice.file_id || voice.file_size>limit || !(voice.duration>0 && voice.duration<=300))throw Error('Check voice size');
  const file=await ctx.api('getFile',{file_id:voice.file_id});
  if(file.file_size>limit)throw Error('Too large');
  const data=await ctx.download(file.file_path);
  const dir=await mkdtemp(join(tmpdir(),'bridge-voice-'));
  try {
    const src=join(dir,'input.ogg'),wav=join(dir,'speech.wav');
    await writeFile(src,data,{mode:0o600});
    if(systemOgg()) await local('/usr/bin/afconvert',['-f','WAVE','-d','LEI16@16000','-c','1',src,wav],{},30000);
    else await local(findTool('ffmpeg'),['-nostdin','-v','error','-protocol_whitelist','file','-f','ogg','-i',src,'-t','301','-vn','-ac','1','-ar','16000','-c:a','pcm_s16le',wav],{},30000);
    if((await stat(wav)).size>300*32000+1024)throw Error('Too long');
    if(cfg.engine==='native' && language.test(cfg.lang))return await native(cfg.lang,wav);
    if(cfg.engine==='whisper' && isAbsolute(cfg.model))return await local(findTool('whisper-cli'),['-m',cfg.model,'-f',wav,'-l','auto','-nt','-np']);
    throw Error('No local engine');
  } finally {await rm(dir,{recursive:true,force:true});}
}
