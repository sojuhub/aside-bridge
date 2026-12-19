import { execFileSync } from 'node:child_process';
import { delimiter, isAbsolute, join } from 'node:path';
import { accessSync, constants, statSync } from 'node:fs';

export const windows = process.platform === 'win32';
export function candidates(tool,win=windows) {
  if (!win) return [tool];
  return tool==='aside' ? ['aside.exe'] : [tool+'.exe',tool+'.cmd',tool+'.bat'];
}
export function findTool(tool) {
  const dirs=(process.env.PATH||'').split(delimiter).map(d=>d.replace(/^"|"$/g,''));
  if (windows && tool==='aside' && process.env.LOCALAPPDATA) dirs.push(join(process.env.LOCALAPPDATA,'Aside','CLI'));
  for(const dir of dirs.filter(isAbsolute)) for(const name of candidates(tool)) {
    const file=join(dir,name);
    try { accessSync(file,constants.X_OK); if(statSync(file).isFile()) return file; } catch {}
  }
}
export function childEnv(home,env=process.env) {
  const result={HOME:home,PATH:env.PATH,LANG:env.LANG||'en_US.UTF-8'};
  for (const k of ['SystemRoot','WINDIR','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','ProgramData','ProgramFiles','PATHEXT','COMSPEC']) {
    if(env[k]) result[k]=env[k];
  }
  return result;
}
// Keep secrets on stdin, not in command arguments. DPAPI is scoped to the signed-in Windows user.
export function keyData(value,encode) {
  if(!windows) return value;
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const code=`$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security;
    $v=[Console]::In.ReadToEnd(); $scope=[Security.Cryptography.DataProtectionScope]::CurrentUser;
    $utf=[Text.Encoding]::UTF8; ` + (encode ?
    '[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($utf.GetBytes($v),$null,$scope)))' :
    '[Console]::Write($utf.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v),$null,$scope)))');
  const output=execFileSync(ps,['-NoProfile','-NonInteractive','-Command',code],{
    input:value,encoding:'utf8',stdio:['pipe','pipe','pipe'],windowsHide:true,timeout:15000
  }).trim();
  if(!output) throw Error('Windows user protection unavailable');
  return output;
}
