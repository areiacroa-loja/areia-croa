const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),{stripTypeScriptTypes}=require('node:module'),{timingSafeEqual}=require('node:crypto');
function harness({configured=true,state='pending',status='aprovado',total=12568,panelTotal=125.68,apiID=138088557}={}){
 let handler;const calls=[],writes=[];
 const env={SUPABASE_URL:'https://unit.test',SUPABASE_SERVICE_ROLE_KEY:'unit-service',SUPABASE_SECRET_KEYS:'{}',APPMAX_CLIENT_ID:configured?'unit-client':'',APPMAX_CLIENT_SECRET:configured?'unit-secret':''};
 const event={event_id:'evt',resource_id:'138088557',state,payload:{event:'OrderPaid',data:{id:138088557,total:panelTotal}}};
 const db={from:()=>({select:()=>({eq:()=>({eq:()=>({maybeSingle:async()=>({data:event,error:null})})})}),update:body=>{writes.push(body);return{eq:()=>({eq:async()=>({error:null})})};}})};
 const source=fs.readFileSync(__dirname+'/appmax-order-verify.ts','utf8').replace(/^import[^\n]*\n/gm,'');
 vm.runInNewContext(stripTypeScriptTypes(source),{createClient:()=>db,timingSafeEqual,Deno:{env:{get:k=>env[k]},serve:fn=>handler=fn},TextEncoder,Response,Request,AbortSignal,URLSearchParams,fetch:async(url,options)=>{calls.push({url,options});return Response.json(url.includes('oauth2/token')?{access_token:'unit-access'}:{data:{order:{id:apiID,status,total_paid:total}}});}});
 return{calls,writes,send:(authorized=true)=>handler(new Request('https://unit.test/verify',{method:'POST',headers:{'Content-Type':'application/json',...(authorized?{apikey:'unit-service'}:{})},body:JSON.stringify({event_id:'evt'})}))};
}
test('Appmax verification is administrative and cannot treat a validation event as a sale',async()=>{
 for(const [options,authorized,expected] of [[{},false,401],[{configured:false},true,503],[{state:'validation'},true,409]]){const h=harness(options);assert.equal((await h.send(authorized)).status,expected);assert.equal(h.calls.length,0);assert.equal(h.writes.length,0);}
});
test('API integer cents are compared with panel BRL decimals; no payments or stock are written',async()=>{
 const h=harness(),r=await h.send(),body=await r.json();assert.equal(r.status,200);assert.equal(body.amount_matches,true);assert.equal(body.paid,true);assert.equal(body.financial_records_changed,false);assert.equal(h.calls[0].options.method,'POST');assert.equal(h.calls[1].options.method,'GET');assert.equal(h.calls[1].url,'https://api.appmax.com.br/v1/orders/138088557');assert.equal(h.writes.length,1);assert.equal(h.writes[0].api_verification.total_paid_cents,12568);assert.equal(JSON.stringify(body).includes('unit-secret'),false);
});
test('refunds, amount changes and unexpected API IDs cannot be silently accepted as matching paid orders',async()=>{
 const refund=await (await harness({status:'estornado'}).send()).json();assert.equal(refund.paid,false);
 const mismatch=await (await harness({total:1256800}).send()).json();assert.equal(mismatch.amount_matches,false);
 for(const options of [{apiID:999},{total:125.68},{panelTotal:'125,68'}]){const h=harness(options);assert.equal((await h.send()).status,502);assert.equal(h.writes.length,0);}
});
