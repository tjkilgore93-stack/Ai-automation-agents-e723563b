// Review-only: no credentials, environment reads, or default network client.
const ENDPOINT = "https://ai-gateway.vercel.sh/v1/chat/completions";
const MODEL = "openai/gpt-4o-mini";
const fail = (code,message) => Object.assign(new Error(message),{code});
const count = n => Number.isSafeInteger(n) && n >= 0;

export function createVercelGatewayMockProvider({enabled=false,mode,transport,contextWindow,maxOutputTokens}={}) {
  if (enabled!==true || mode!=="mock") throw fail("GATEWAY_DISABLED","Only mock evaluation is permitted.");
  if (typeof transport!=="function" || !Number.isSafeInteger(contextWindow) ||
      !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens<1 || maxOutputTokens>2048 ||
      contextWindow<=maxOutputTokens) throw fail("GATEWAY_CONFIG","Invalid mock configuration.");
  return Object.freeze({
    model:MODEL, providerName:"vercel-gateway-mock", reservationMode:"context-window",
    retainReservationOnFailure:true, maxOutputTokens,
    capabilities:Object.freeze({streaming:false,structuredOutput:false,toolCalling:false,contextWindow}),
    async generate({messages,signal}={}) {
      if (signal?.aborted) throw fail("CANCELLED","Cancelled before dispatch.");
      if (!Array.isArray(messages) || messages.length<1 || messages.length>100 ||
          messages.some(m=>!m || !["system","user","assistant"].includes(m.role) ||
            typeof m.content!=="string" || m.content.length>20000) ||
          messages.reduce((n,m)=>n+m.content.length,0)>80000) throw fail("INVALID_MESSAGES","Bounded text messages required.");
      let response;
      try {
        response=await transport(ENDPOINT,{method:"POST",headers:{"content-type":"application/json"},redirect:"error",
          body:JSON.stringify({model:MODEL,messages:messages.map(({role,content})=>({role,content})),max_tokens:maxOutputTokens,stream:false}),signal});
      } catch { throw fail("GATEWAY_TRANSPORT","Mock transport failed; usage uncertain."); }
      if (response?.status!==200) throw fail("GATEWAY_HTTP","Mock response was unsuccessful.");
      let p;
      try { p=await response.json(); } catch { throw fail("GATEWAY_RESPONSE","Invalid mock response."); }
      const c=p?.choices?.[0],m=c?.message;
      if (!Array.isArray(p?.choices)||p.choices.length!==1||m?.role!=="assistant"||
          typeof m.content!=="string"||!m.content.trim()||m.content.length>80000||
          (m.tool_calls!=null&&(!Array.isArray(m.tool_calls)||m.tool_calls.length!==0))||
          m.function_call!=null||m.refusal!=null||!["stop","length"].includes(c.finish_reason)||
          typeof p.id!=="string"||!/^[A-Za-z0-9._:-]{1,200}$/.test(p.id))
        throw fail("GATEWAY_RESPONSE","Unsupported mock text response.");
      const i=p.usage?.prompt_tokens,o=p.usage?.completion_tokens;
      if (!count(i)||!count(o)||o<1||o>maxOutputTokens||i+o>contextWindow||
          (p.usage.total_tokens!==undefined&&p.usage.total_tokens!==i+o))
        throw fail("GATEWAY_USAGE","Usage missing or outside configured limits.");
      return {output:m.content,usage:{inputTokens:i,outputTokens:o},providerRequestId:p.id};
    }
  });
}
