import {createClient} from 'npm:@supabase/supabase-js@2';
import {timingSafeEqual} from 'node:crypto';

const service=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
const adminKeys=[service,...Object.values(JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS')||'{}'))].filter((x):x is string=>typeof x==='string'&&Boolean(x));
const db=createClient(Deno.env.get('SUPABASE_URL')!,service,{auth:{persistSession:false,autoRefreshToken:false}});
const clientID=Deno.env.get('APPMAX_CLIENT_ID')||'',clientSecret=Deno.env.get('APPMAX_CLIENT_SECRET')||'';
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
function admin(req:Request){
 const keys=[req.headers.get('apikey')||'',(req.headers.get('Authorization')||'').replace(/^Bearer\s+/i,'')];
 return keys.some(value=>adminKeys.some(key=>{const a=new TextEncoder().encode(value),b=new TextEncoder().encode(key);return a.length===b.length&&timingSafeEqual(a,b);}));
}
function orderID(value:unknown){
 if(typeof value==='number'&&!Number.isSafeInteger(value))throw Error('invalid_order_id');
 const id=String(value??'');if(!/^[1-9][0-9]{0,29}$/.test(id))throw Error('invalid_order_id');return id;
}
function centsFromPanel(value:unknown){
 if(typeof value!=='number'&&typeof value!=='string')throw Error('invalid_panel_total');
 const text=String(value);if(!/^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$/.test(text))throw Error('invalid_panel_total');
 const [whole,decimal='']=text.split('.'),cents=Number(whole)*100+Number(decimal.padEnd(2,'0'));
 if(!Number.isSafeInteger(cents)||cents<=0)throw Error('invalid_panel_total');return cents;
}
async function verifiedOrder(id:string){
 // This module only obtains a token and READS an existing order. It never
 // creates payments, refunds, checkout integrations or inventory movements.
 const auth=await fetch('https://auth.appmax.com.br/oauth2/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'client_credentials',client_id:clientID,client_secret:clientSecret})});
 if(!auth.ok)throw Error('appmax_auth_unavailable');
 const token=await auth.json();if(typeof token.access_token!=='string'||!token.access_token)throw Error('invalid_appmax_token');
 const response=await fetch('https://api.appmax.com.br/v1/orders/'+orderID(id),{method:'GET',redirect:'error',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+token.access_token,Accept:'application/json'}});
 if(!response.ok)throw Error('appmax_order_unavailable');
 const data=await response.json(),order=data.data?.order;
 if(!order||orderID(order.id)!==id||!Number.isSafeInteger(order.total_paid)||order.total_paid<0||typeof order.status!=='string')throw Error('invalid_appmax_order');
 return {order_id:id,status:order.status.trim().toLowerCase(),total_paid_cents:order.total_paid};
}
Deno.serve(async req=>{
 if(req.method==='GET')return reply({service:'appmax-order-verify',ready:Boolean(clientID&&clientSecret),mode:'verify_only'});
 if(req.method!=='POST')return reply({error:'method_not_allowed'},405);
 if(!admin(req))return reply({error:'admin_required'},401);
 if(!clientID||!clientSecret)return reply({error:'appmax_credentials_missing'},503);
 try{
  const body=await req.json();if(typeof body.event_id!=='string'||!body.event_id||body.event_id.length>200)return reply({error:'event_id_required'},400);
  const saved=await db.from('commerce_events').select('event_id,resource_id,payload,state').eq('provider','appmax').eq('event_id',body.event_id).maybeSingle();
  if(saved.error)throw Error('event_read_failed');
  const event=saved.data;if(!event)return reply({error:'event_not_found'},404);
  if(event.state==='validation')return reply({error:'test_event_not_a_sale'},409);
  if(!['OrderPaid','OrderPaidByPix','OrderApproved','OrderUpSold'].includes(event.payload?.event))return reply({error:'event_requires_separate_reconciliation'},409);
  const id=orderID(event.resource_id);
  if(orderID(event.payload?.data?.id)!==id)throw Error('event_order_id_mismatch');
  const checked=await verifiedOrder(id),panelTotal=centsFromPanel(event.payload?.data?.total);
  const verification={...checked,panel_total_cents:panelTotal,amount_matches:checked.total_paid_cents===panelTotal,paid:checked.status==='aprovado'&&checked.total_paid_cents>0};
  const recorded=await db.from('commerce_events').update({api_verification:verification,verified_at:new Date().toISOString(),verification_error:null}).eq('provider','appmax').eq('event_id',body.event_id);
  if(recorded.error)throw Error('verification_not_saved');
  return reply({ok:true,...verification,financial_records_changed:false,inventory_changed:false});
 }catch(error){
  const allowed=['invalid_order_id','invalid_panel_total','appmax_auth_unavailable','invalid_appmax_token','appmax_order_unavailable','invalid_appmax_order','event_read_failed','event_order_id_mismatch','verification_not_saved'];
  const code=String((error as Error)?.message||'');return reply({error:allowed.includes(code)?code:'verification_failed'},502);
 }
});
