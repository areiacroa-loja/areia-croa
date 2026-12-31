const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/auth-security.js','utf8');

function harness({session=true,level='aal1',factors=[],fail=null}={}){
 const nodes=new Map(),calls=[];let boots=0,authEvent;
 function node(id){
  if(!nodes.has(id))nodes.set(id,{hidden:true,value:'',textContent:'',children:[],handlers:{},attrs:{},
   classList:{values:new Set(id==='app-root'?['hidden']:[]),add(v){this.values.add(v)},remove(v){this.values.delete(v)}},
   addEventListener(event,fn){this.handlers[event]=fn},focus(){},replaceChildren(){this.children=[]},appendChild(n){this.children.push(n)},removeAttribute(k){delete this.attrs[k];delete this[k]}});
  return nodes.get(id);
 }
 const ok=data=>({data,error:null});
 const context={document:{getElementById:node,createElement:()=>({})},window:{},Date,setTimeout,encodeURIComponent,
  iniciarApp:async()=>{boots++;node('app-root').classList.remove('hidden')},location:{reload(){calls.push('reload')}},
  sb:{auth:{getSession:async()=>ok({session:session?{}:null}),signOut:async()=>ok({}),onAuthStateChange(fn){authEvent=fn},mfa:{
   getAuthenticatorAssuranceLevel:async()=>fail?{error:Error('offline')}:ok({currentLevel:level}),
   listFactors:async()=>ok({totp:factors}),
   enroll:async()=>{calls.push('enroll');return ok({id:'new-factor',totp:{qr_code:'<svg></svg>',secret:'unit-test-only'}})},
   challengeAndVerify:async data=>{calls.push(data);if(data.code!=='123456')return {error:Error('bad code')};level='aal2';return ok({})}
  }}}};
 vm.createContext(context);vm.runInContext(source,context);
 return {context,node,calls,get boots(){return boots},authEvent:(...args)=>authEvent(...args),
  submit:async(code)=>{node('mfa-code').value=code;await node('mfa-form').handlers.submit({preventDefault(){}})}};
}
test('first factor with an enrolled authenticator never boots or reveals cached app',async()=>{
 const h=harness({factors:[{id:'f1',status:'verified'}]});await h.context.iniciarApp();
 assert.equal(h.boots,0);assert.ok(h.node('app-root').classList.values.has('hidden'));assert.equal(h.node('mfa-code-box').hidden,false);
 await h.submit('000000');assert.equal(h.boots,0);
 await h.submit('123456');assert.equal(h.boots,1);assert.equal(h.node('mfa-code').value,'');
});
test('new user must enroll and verify; setup secrets are cleared after verification',async()=>{
 const h=harness();await h.context.iniciarApp();assert.equal(h.boots,0);assert.equal(h.node('mfa-enroll').hidden,false);
 await h.node('mfa-enroll').handlers.click();assert.equal(h.node('mfa-secret').textContent,'unit-test-only');
 await h.submit('123456');assert.equal(h.boots,1);assert.equal(h.node('mfa-secret').textContent,'');assert.equal(h.node('mfa-qr').src,undefined);
});
test('verified sessions enter without asking for a code again',async()=>{
 const h=harness({level:'aal2'});await h.context.iniciarApp();assert.equal(h.boots,1);assert.equal(h.calls.length,0);
});
test('offline assurance checks fail closed and never reveal the dashboard',async()=>{
 const h=harness({fail:true});await h.context.iniciarApp();assert.equal(h.boots,0);assert.ok(h.node('app-root').classList.values.has('hidden'));
});
test('missing sessions return to password login without starting the app',async()=>{
 const h=harness({session:false});await h.context.iniciarApp();assert.equal(h.boots,0);assert.equal(h.node('login-password-fields').hidden,false);
});
test('malformed codes never reach verification and unverified factors cannot challenge',async()=>{
 const h=harness({factors:[{id:'pending',status:'unverified'}]});await h.context.iniciarApp();await h.submit('123456');assert.equal(h.calls.length,0);
});
test('parallel initializations share one gate, and logout hides data and clears enrollment material',async()=>{
 const h=harness({level:'aal2'});await Promise.all([h.context.iniciarApp(),h.context.iniciarApp()]);assert.equal(h.boots,1);
 h.node('mfa-secret').textContent='unit-test-only';h.authEvent('SIGNED_OUT');assert.equal(h.node('mfa-secret').textContent,'');assert.ok(h.node('app-root').classList.values.has('hidden'));
});
test('a selected second verified authenticator is used for verification',async()=>{
 const h=harness({factors:[{id:'f1',status:'verified'},{id:'f2',status:'verified'}]});await h.context.iniciarApp();
 h.node('mfa-factor').handlers.change({target:{value:'f2'}});await h.submit('123456');assert.equal(h.calls[0].factorId,'f2');
});

test('logout during an in-flight assurance check cannot reopen cached data',async()=>{
 const h=harness({level:'aal2'});let release,started;
 const ready=new Promise(resolve=>{started=resolve});
 h.context.sb.auth.mfa.getAuthenticatorAssuranceLevel=()=>new Promise(resolve=>{release=resolve;started()});
 const opening=h.context.iniciarApp();await ready;
 h.authEvent('SIGNED_OUT');release({data:{currentLevel:'aal2'},error:null});await opening;
 assert.equal(h.boots,0);assert.ok(h.node('app-root').classList.values.has('hidden'));
});
test('the normal login and restored session require the security module to be loaded',()=>{
 const html=fs.readFileSync(__dirname+'/index.html','utf8');
 const start=html.indexOf('async function abrirPainelSeguro()'),end=html.indexOf('async function iniciarApp()',start);
 const code=html.slice(start,end),nodes=new Map();let legacyBoots=0;
 const c={window:{},document:{getElementById:id=>{if(!nodes.has(id))nodes.set(id,{value:'',textContent:''});return nodes.get(id)}},s:()=>'',iniciarApp:()=>{legacyBoots++},sb:{auth:{signInWithPassword:async()=>({error:null}),getSession:async()=>({data:{session:{}}})}}};
 vm.createContext(c);vm.runInContext(code,c);
 return Promise.all([c.fazerLogin(),c.checarSessao()]).then(()=>{assert.equal(legacyBoots,0);assert.match(nodes.get('login-error').textContent,/segurança/)});
});
