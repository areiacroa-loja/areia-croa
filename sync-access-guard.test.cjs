const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const guard=fs.readFileSync(__dirname+'/sync-access-guard.js','utf8');
function setup({user='owner',sub='owner',aal='aal2',error=false}={}){
 const c={};vm.createContext(c);vm.runInContext(guard,c);
 return {check:c.requireSyncMfa,client:{auth:{getUser:async()=>({data:{user:user?{id:user}:null},error:error?{}:null}),getClaims:async()=>({data:{claims:{sub,aal}},error:null})}}};
}
const req=(token='',key='')=>({headers:{get:n=>n==='Authorization'?token?'Bearer '+token:'':n==='apikey'?key:''}});
test('syncs deny anonymous, invalid and first-factor sessions',async()=>{
 for(const scenario of [{user:null},{aal:'aal1'},{sub:'different'},{error:true}]){
  const {check,client}=setup(scenario);assert.ok([401,403].includes(await check(req('session'),client,'backend-key')));
 }
 const {check,client}=setup();assert.equal(await check(req(),client,'backend-key'),401);
});
test('verified second-factor and existing backend automation retain access',async()=>{
 const {check,client}=setup();assert.equal(await check(req('session'),client,'backend-key'),null);
 const noAuth={auth:{getUser:()=>{throw Error('backend must not use user auth')}}};
 assert.equal(await check(req('backend-key'),noAuth,'backend-key'),null);
 assert.equal(await check(req('','backend-key'),noAuth,'backend-key'),null);
 assert.equal(await check(req('','publishable-key'),client,'backend-key'),401);
});
test('deployed sync sources embed the tested guard before work starts',()=>{
 for(const name of ['meta-ads-sync','shopify-traffic-sync','yampi-catalog-sync']){
  const s=fs.readFileSync(__dirname+'/'+name+'.ts','utf8').replace(/\r\n/g,'\n');
  assert.ok(s.includes(guard.trim()));
  assert.ok(s.indexOf('await requireSyncMfa')<s.indexOf('let body:',s.indexOf('Deno.serve')));
 }
});
