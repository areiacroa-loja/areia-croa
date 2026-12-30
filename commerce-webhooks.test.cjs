const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {stripTypeScriptTypes}=require('node:module');
function receiver({configured=true,dbError=false,background=false,verifyFetch=null}={}){
 let handler;const writes=[],tasks=[],calls=[],failures=[],key='unit-test-only-webhook-key';
 const db={rpc:async(name,args)=>{writes.push({name,args});return {data:{received:true,duplicate:false},error:dbError?{message:'unavailable'}:null}},from:()=>({update:body=>({eq:()=>({eq:()=>({is:async()=>{failures.push(body);return{error:null};}})})})})};
 const source=fs.readFileSync(__dirname+'/appmax-webhook.ts','utf8').replace(/^import[^\n]*\n/,'');
 const c=vm.createContext({createClient:()=>db,Deno:{env:{get:k=>k==='APPMAX_WEBHOOK_SECRET'?(configured?key:''):k==='SUPABASE_URL'?'https://unit.test':'unit-only'},serve:fn=>handler=fn},Response,Request,TextEncoder,TextDecoder,Uint8Array,crypto,AbortSignal,...(background?{EdgeRuntime:{waitUntil:p=>tasks.push(p)}}:{}),fetch:async(url,options)=>{calls.push({url,options,alreadyStored:writes.length>0});return verifyFetch?verifyFetch():Response.json({ok:true});}});
 vm.runInContext(stripTypeScriptTypes(source),c);
 async function send(payload,{valid=true,raw:override}={}){
  const raw=override??JSON.stringify(payload),hmac=await crypto.subtle.importKey('raw',new TextEncoder().encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const signature=Buffer.from(await crypto.subtle.sign('HMAC',hmac,new TextEncoder().encode(raw))).toString('hex');
  return handler(new Request('https://unit.test/appmax-webhook',{method:'POST',headers:{Signature:valid?signature:'0'.repeat(64)},body:raw}));
 }
 return {writes,send,handler,tasks,calls,failures};
}
const event={event_id:'event-1',event:'OrderApproved',data:{id:42,total:100}};
test('Appmax commits a correctly signed panel event before acknowledging it',async()=>{
 const h=receiver(),res=await h.send(event);assert.equal(res.status,200);assert.equal(h.writes.length,1);assert.equal(h.writes[0].args.p_resource,'42');assert.equal(h.writes[0].name,'commerce_receive');
});
test('Appmax rejects unsigned or forged events, missing configuration and malformed envelopes without writes',async()=>{
 for(const [options,body,requestOptions,status] of [[{},event,{valid:false},401],[{configured:false},event,{},503],[{}, {...event,event_id:''},{},400],[{}, {...event,app_id:'different-appstore-envelope'},{},400],[{},event,{raw:'{'},400]]){
  const h=receiver(options);assert.equal((await h.send(body,requestOptions)).status,status);assert.equal(h.writes.length,0);
 }
});
test('Appmax never acknowledges a failed durable write or handles a payment as a stock decrement',async()=>{
 const h=receiver({dbError:true});assert.equal((await h.send(event)).status,503);assert.equal(h.writes.length,1);assert.equal(h.writes[0].name,'commerce_receive');
});
test('Appmax enforces a body limit even without a content-length header',async()=>{
 const h=receiver();assert.equal((await h.send(event,{raw:'x'.repeat(1048577)})).status,413);assert.equal(h.writes.length,0);
});
test('signed paid events are committed before nonblocking verification, and failures remain retryable',async()=>{
 let release;const external=new Promise(resolve=>release=resolve),h=receiver({background:true,verifyFetch:()=>external});
 assert.equal((await h.send(event)).status,200);assert.equal(h.tasks.length,1);assert.equal(h.calls[0].alreadyStored,true);assert.equal(h.calls[0].url,'https://unit.test/functions/v1/appmax-order-verify');assert.equal(JSON.parse(h.calls[0].options.body).event_id,event.event_id);
 release(Response.json({error:'unavailable'},{status:503}));await Promise.all(h.tasks);assert.equal(h.failures[0].verification_error,'verification_http_503');
 for(const [opts,payload] of [[{dbError:true},event],[{}, {...event,event:'OrderRefund'}]]){const t=receiver({...opts,background:true});await t.send(payload);assert.equal(t.tasks.length,0);assert.equal(t.calls.length,0);}
});
