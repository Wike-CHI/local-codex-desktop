'use strict';
const {runDetonation}=require('./detonation-harness.cjs');
let input='',tooLarge=false;process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>{input+=chunk;if(input.length>2*1024*1024){tooLarge=true;process.stdin.destroy();}});
process.stdin.on('end',async()=>{try{if(tooLarge)throw Error('input too large');const result=await runDetonation(JSON.parse(input));process.stdout.write(JSON.stringify(result));}catch(error){process.stderr.write(String(error.message||error).slice(0,2000));process.exitCode=1;}});
