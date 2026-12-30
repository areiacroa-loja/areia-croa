import { createClient } from 'npm:@supabase/supabase-js@2';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
 auth: { persistSession: false, autoRefreshToken: false }
});
const secret = Deno.env.get('APPMAX_WEBHOOK_SECRET') || '';
const paidTopics=new Set(['OrderApproved','OrderPaid','OrderPaidByPix','OrderUpSold']);
const json = (body: unknown, status=200) => new Response(JSON.stringify(body), {status,headers:{'content-type':'application/json','cache-control':'no-store'}});

async function verifySavedEvent(eventId:string){
 let failure='';
 try{
  const response=await fetch(Deno.env.get('SUPABASE_URL')!.replace(/\/$/,'')+'/functions/v1/appmax-order-verify',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
   headers:{'Content-Type':'application/json',Authorization:'Bearer '+Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,apikey:Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!},
   body:JSON.stringify({event_id:eventId})
  });
  if(!response.ok)failure='verification_http_'+response.status;
 }catch(_){failure='verification_unavailable';}
 if(failure){
  // Keep the durable event for an administrative retry. A late network error
  // must not overwrite a verification that the other function already saved.
  await db.from('commerce_events').update({verification_error:failure}).eq('provider','appmax').eq('event_id',eventId).is('verified_at',null);
 }
}

async function verify(raw: Uint8Array, signature: string, keyText: string) {
 if (!keyText || !/^[a-fA-F0-9]{64}$/.test(signature)) return false;
 const signatureBytes = Uint8Array.from(signature.match(/../g)!, pair=>parseInt(pair,16));
 const key = await crypto.subtle.importKey('raw',new TextEncoder().encode(keyText),{name:'HMAC',hash:'SHA-256'},false,['verify']);
 return crypto.subtle.verify('HMAC',key,signatureBytes,raw);
}

Deno.serve(async req => {
 if(req.method==='GET')return json({service:'appmax-webhook',ready:Boolean(secret),mode:'capture_with_verification'});
 if(req.method!=='POST')return json({error:'method_not_allowed'},405);
 if(!secret)return json({error:'webhook_not_configured'},503);
 if(Number(req.headers.get('content-length')||0)>1048576)return json({error:'payload_too_large'},413);
 try {
  const reader=req.body?.getReader();if(!reader)return json({error:'empty_body'},400);
  const chunks:Uint8Array[]=[];let length=0;
  for(;;){const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.length;if(length>1048576){await reader.cancel();return json({error:'payload_too_large'},413);}chunks.push(chunk.value);}
  const raw=new Uint8Array(length);let offset=0;for(const chunk of chunks){raw.set(chunk,offset);offset+=chunk.length;}
  if(!await verify(raw,req.headers.get('Signature')||'',secret))return json({error:'invalid_signature'},401);
  let body:any;
  try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch(_){return json({error:'invalid_json'},400);}
  // This integration accepts panel webhooks, not the different Appstore envelope.
  if(typeof body.event_id!=='string'||!body.event_id||body.event_id.length>200||typeof body.event!=='string'||!body.event||body.event.length>200||!body.data||typeof body.data!=='object'||Array.isArray(body.data)||body.app_id)return json({error:'invalid_panel_event'},400);
  const saved=await db.rpc('commerce_receive',{p_provider:'appmax',p_event_id:body.event_id,p_topic:body.event,p_resource:String(body.data.id||''),p_payload:body});
  if(saved.error)return json({error:'event_not_saved'},503);
  if(paidTopics.has(body.event)&&typeof EdgeRuntime!=='undefined'){
   EdgeRuntime.waitUntil(verifySavedEvent(body.event_id).catch(()=>{}));
  }
  // Only acknowledge after durable commit. No inventory decrement here: Shopify
  // owns the absolute stock; payments must never decrement the same item again.
  return json(saved.data);
 }catch(_){return json({error:'receive_failed'},503);}
});
