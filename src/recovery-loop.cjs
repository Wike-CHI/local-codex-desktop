'use strict';
// Keep retrying transient recovery errors without overlapping long kernel calls.
function createRecoveryTick({recover,onRecovered,onError,now=Date.now}){
 let busy=false,lastError=0;
 return async()=>{
  if(busy)return;
  busy=true;
  try{const items=await recover();lastError=0;if(items.length)onRecovered(items);}
  catch(error){const time=now();if(!lastError||time-lastError>=60000){lastError=time;onError(error);}}
  finally{busy=false;}
 };
}
module.exports={createRecoveryTick};
