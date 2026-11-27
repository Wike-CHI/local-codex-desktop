'use strict';
const fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const MARKER='local-codex-capability-migration-v1\n';
function fail(){throw new Error('能力迁移未完成或数据库不可用；请保留数据并从可信备份恢复');}
function inspectDatabase(file){
 let stat;try{stat=fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')return 'absent';fail();}
 if(!stat.isFile()||stat.isSymbolicLink())fail();
 let db;try{
  db=new DatabaseSync(file,{readOnly:true});db.exec('PRAGMA query_only=ON; BEGIN');
  const check=db.prepare('PRAGMA quick_check').all();if(check.length!==1||Object.values(check[0])[0]!=='ok')fail();
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('capability_state','capability_state_meta')").all().map(x=>x.name));
  if(!tables.size){db.exec('COMMIT');return 'unmigrated';}if(tables.size!==2)fail();
  const row=db.prepare('SELECT revision, config_json FROM capability_state WHERE id=1').get();
  const meta=db.prepare("SELECT value FROM capability_state_meta WHERE key='legacy_imported'").get();
  if(!row||!Number.isSafeInteger(Number(row.revision))||Number(row.revision)<1||meta?.value!=='1')fail();
  const config=JSON.parse(row.config_json);if(!config||typeof config!=='object'||Array.isArray(config)||!Array.isArray(config.mcpServers))fail();
  db.exec('COMMIT');return 'migrated';
 }catch{fail();}finally{if(db)try{db.close();}catch{}}
}
function readMarker(file){
 let fd,found=false;try{const st=fs.lstatSync(file);found=true;if(!st.isFile()||st.isSymbolicLink()||st.size!==Buffer.byteLength(MARKER))fail();fd=fs.openSync(file,'r');const actual=fs.fstatSync(fd);if(!actual.isFile()||actual.dev!==st.dev||actual.ino!==st.ino||fs.readFileSync(fd,'utf8')!==MARKER)fail();return true;}catch(error){if(error.code==='ENOENT'&&!found)return false;fail();}finally{if(fd!==undefined)fs.closeSync(fd);}
}
// Must run before Store opens or creates the database, under the application's
// single-instance lock. A failed/interrupted first migration requires recovery.
// File fsync does not establish directory durability on all Windows filesystems;
// simultaneous deletion/rollback of both marker and database is undetectable.
function prepareCapabilityMigration({databaseFile,markerFile}){
 if(typeof databaseFile!=='string'||typeof markerFile!=='string'||!databaseFile||!markerFile||databaseFile===markerFile)fail();
 const marker=readMarker(markerFile),database=inspectDatabase(databaseFile);
 if(marker){if(database!=='migrated')fail();return 'ready';}
 if(database==='migrated')fail();
 let fd;try{fd=fs.openSync(markerFile,'wx',0o600);fs.writeFileSync(fd,MARKER,'utf8');fs.fsyncSync(fd);}catch{fail();}finally{if(fd!==undefined)fs.closeSync(fd);}
 return 'migration-required';
}
module.exports={prepareCapabilityMigration};
