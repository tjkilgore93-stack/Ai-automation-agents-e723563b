import {openHarness} from './workflow.mjs';
process.once('message',({settings,sourceToken})=>{
 const h=openHarness(settings);
 process.once('message',async message=>{
  try {
   if(message!=='go')throw Error('unexpected fixture command');
   const r=await h.intake(new Request('https://internal.example.invalid/intake',{method:'POST',headers:{authorization:'Bearer '+settings.secret,origin:settings.sources[0].origin,'idempotency-key':'process-event-0001','content-type':'application/json'},body:JSON.stringify({sourceToken,consent:true,email:'parallel-process@example.invalid'})}));
   process.send({status:r.status,body:await r.json()},()=>{h.close();process.disconnect()});
  } catch(e){h.close();process.send({error:e.message},()=>process.disconnect())}
 });
 process.send({ready:true});
});
