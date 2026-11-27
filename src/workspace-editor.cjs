'use strict';
const fs=require('node:fs');
const crypto=require('node:crypto');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const MAX_BYTES=1024*1024;
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function readFile(file){
 const stat=fs.statSync(file);if(!stat.isFile()||stat.size>MAX_BYTES)throw new Error('只能编辑不超过 1 MB 的文本文件');
 const data=fs.readFileSync(file);if(data.includes(0))throw new Error('不支持编辑二进制文件');
 let content;try{content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);}catch{throw new Error('仅支持 UTF-8 文本文件');}
 return {path:file,content,revision:digest(data)};
}
function saveFile(file,content,revision){
 if(typeof content!=='string'||typeof revision!=='string'||!/^\w{64}$/.test(revision))throw new Error('文件或版本无效');
 const bytes=Buffer.from(content,'utf8');if(bytes.length>MAX_BYTES||bytes.includes(0))throw new Error('文本文件超过 1 MB 或包含无效字符');
 const old=readFile(file);if(old.revision!==revision)throw new Error('文件已在外部修改，请重新打开后再保存');
 // Validate write permission on the target before staging a replacement.
 const fd=fs.openSync(file,'r+');
 try{if(digest(fs.readFileSync(fd))!==revision)throw new Error('文件已在外部修改，请重新打开后再保存');}finally{fs.closeSync(fd);}
 if(process.platform==='win32')replaceWindows(file,bytes,revision);
 else {const temp=path.join(path.dirname(file),`.local-editor-${crypto.randomUUID()}.tmp`);try{const fd=fs.openSync(temp,'wx',fs.statSync(file).mode);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}if(readFile(file).revision!==revision)throw new Error('文件已在外部修改，请重新打开后再保存');fs.renameSync(temp,file);}finally{try{fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}}}
 return {path:file,content,revision:digest(bytes)};
}
// ReplaceFile preserves the target ACL when the temporary file lives beside it
// and is created with the target security descriptor. The open handle denies
// delete sharing until staging completes. A process with DELETE_CHILD on the
// parent can still race the brief close-to-replace interval; this is not CAS.
const replaceScript=`$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WorkspaceReplaceFile {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] private static extern bool ReplaceFile(string a,string b,string c,uint f,IntPtr e,IntPtr r);
 public static int Run(string a,string b) { return ReplaceFile(a,b,null,0,IntPtr.Zero,IntPtr.Zero) ? 0 : Marshal.GetLastWin32Error(); }
}
'@
$section=[Security.AccessControl.AccessControlSections]'Access, Owner'
$original=[IO.File]::GetAccessControl($env:LOCAL_EDITOR_TARGET)
$rights=[Security.AccessControl.FileSystemRights]::ReadData -bor [Security.AccessControl.FileSystemRights]::WriteData
$stream=[IO.FileStream]::new($env:LOCAL_EDITOR_TEMP,[IO.FileMode]::CreateNew,$rights,[IO.FileShare]::None,4096,[IO.FileOptions]::None,$original)
try {
 $stage=[IO.File]::GetAccessControl($env:LOCAL_EDITOR_TEMP)
 # The AUTO_INHERITED control bit may differ on a freshly created file;
 # compare owner and every ACE, retaining the protection bit and ACE flags.
 $a=$stage.GetSecurityDescriptorSddlForm($section).Replace('D:AI(','D:(').Replace('D:PAI(','D:P(')
 $b=$original.GetSecurityDescriptorSddlForm($section).Replace('D:AI(','D:(').Replace('D:PAI(','D:P(')
 if($a -ne $b){throw 'Staging ACL differs from target'}
 [Console]::OpenStandardInput().CopyTo($stream);$stream.Flush($true)
}finally{$stream.Dispose()}
$stage=[IO.File]::GetAccessControl($env:LOCAL_EDITOR_TEMP)
$a=$stage.GetSecurityDescriptorSddlForm($section).Replace('D:AI(','D:(').Replace('D:PAI(','D:P(')
if($a -ne $b){throw 'Staging ACL changed'}
$check=[Security.Cryptography.SHA256]::Create();$stageFile=[IO.File]::OpenRead($env:LOCAL_EDITOR_TEMP)
try{$stageHash=[BitConverter]::ToString($check.ComputeHash($stageFile)).Replace('-','').ToLowerInvariant()}finally{$stageFile.Dispose();$check.Dispose()}
if($stageHash -ne $env:LOCAL_EDITOR_CONTENT_HASH){throw 'Staging content changed'}
$sha=[Security.Cryptography.SHA256]::Create();$target=[IO.File]::OpenRead($env:LOCAL_EDITOR_TARGET)
try{$hash=[BitConverter]::ToString($sha.ComputeHash($target)).Replace('-','').ToLowerInvariant()}finally{$target.Dispose();$sha.Dispose()}
if($hash -ne $env:LOCAL_EDITOR_REVISION){exit 23}
$code=[WorkspaceReplaceFile]::Run($env:LOCAL_EDITOR_TARGET,$env:LOCAL_EDITOR_TEMP)
if($code -ne 0){exit 24}
`;
function replaceWindows(file,bytes,revision){
 const root=process.env.SystemRoot||process.env.SYSTEMROOT;if(!root)throw new Error('系统路径不可用，无法安全保存');
 const executable=path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const temp=path.join(path.dirname(file),`.local-editor-${crypto.randomUUID()}.tmp`);
 try{execFileSync(executable,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(replaceScript,'utf16le').toString('base64')],{env:{...process.env,LOCAL_EDITOR_TARGET:file,LOCAL_EDITOR_TEMP:temp,LOCAL_EDITOR_REVISION:revision,LOCAL_EDITOR_CONTENT_HASH:digest(bytes)},input:bytes,stdio:'pipe',timeout:20000});}
 catch(error){if(error.status===23)throw new Error('文件已在外部修改，请重新打开后再保存');throw new Error('无法安全替换文件，请检查权限或文件占用状态');}
 finally{try{fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}}
}
module.exports={readFile,saveFile,_windowsReplaceScript:replaceScript};
