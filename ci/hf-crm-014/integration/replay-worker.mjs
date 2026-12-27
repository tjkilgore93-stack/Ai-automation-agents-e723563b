import {parentPort,workerData} from 'node:worker_threads';
import {openHarness} from './workflow.mjs';
const {settings,barrier,sourceToken}=workerData;
const h=openHarness(settings);
const shared=new Int32Array(barrier);
try {
  Atomics.add(shared,0,1);
  parentPort.postMessage({ready:true});
  Atomics.wait(shared,1,0,10000);
  const r=await h.intake(new Request('https://internal.example.invalid/intake',{method:'POST',headers:{authorization:'Bearer '+settings.secret,origin:settings.sources[0].origin,'idempotency-key':'parallel-event-0001','content-type':'application/json'},body:JSON.stringify({sourceToken,consent:true,email:'parallel@example.invalid'})}));
  parentPort.postMessage({status:r.status,body:await r.json()});
} finally {h.close()}
