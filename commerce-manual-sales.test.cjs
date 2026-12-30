const {test}=require('node:test'),assert=require('node:assert/strict');
const {payment,fees}=require('./commerce-manual-sales');
test('manual references distinguish direct Pix from Appmax and canonicalize provider IDs',()=>{
 assert.deepEqual(payment('appmax','000123'),{payment_provider:'appmax',payment_reference:'123'});
 assert.equal(payment('pix_direto',' e123AbC ').payment_reference,'E123ABC');
 assert.equal(payment('pix_direto','').payment_reference,null);
 for(const [provider,ref] of [['appmax',''],['appmax','000'],['appmax','12abc'],['unknown','123']])assert.throws(()=>payment(provider,ref));
});
test('unknown manual fees remain pending instead of applying Yampi or gateway rates',()=>{
 const missing=fees({method:'pix',gateway:''},150);assert.equal(missing.taxa_gateway,null);assert.equal(missing.checkout_yampi,false);assert.equal(missing.taxa_yampi,0);assert.equal(missing.taxas_origem,'pendente');assert.equal(missing.liquido_gateway,null);
 const zero=fees({method:'pix',gateway:0},150);assert.equal(zero.taxas,0);assert.equal(zero.taxas_origem,'informado');
 const actual=fees({method:'credit_card',gateway:7.53,interest:3,installments:2},150);assert.equal(actual.taxas,10.53);assert.equal(actual.liquido_gateway,139.47);
 assert.throws(()=>fees({gateway:151},150));assert.throws(()=>fees({gateway:-1},150));
});
