'use strict';
// Isolated Electron test entry: hold startup protection until the test releases it.
const protection=require('../src/process-job.cjs');
protection.protectProcessTree=()=>new Promise(resolve=>{globalThis.releaseTestTerminalProtection=resolve;});
require('../src/main.cjs');
