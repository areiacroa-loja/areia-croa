(function(root){
 'use strict';
 function money(v){const n=Number(v);if(!Number.isFinite(n)||n<0)throw Error('Informe valores monetários válidos.');return Math.round((n+Number.EPSILON)*100)/100;}
 function payment(provider,reference){
  reference=String(reference||'').trim();
  if(!['pix_direto','appmax','outro'].includes(provider))throw Error('Escolha a origem do pagamento.');
  if(reference.length>200)throw Error('Identificador do pagamento muito longo.');
  if(provider==='appmax'){if(!/^\d{1,30}$/.test(reference)||!reference.replace(/^0+/,''))throw Error('Informe o ID do pedido na Appmax.');reference=reference.replace(/^0+/,'');}
  if(provider==='pix_direto')reference=reference.toUpperCase();
  return {payment_provider:provider,payment_reference:reference||null};
 }
 function fees({gateway,interest=0,method='unknown',installments=1},gross){
  gross=money(gross);interest=money(interest);gateway=gateway===''||gateway===null||gateway===undefined?null:money(gateway);
  if(interest>gross||(gateway!==null&&gateway>gross))throw Error('As taxas não podem superar a receita.');
  if(!Number.isInteger(Number(installments))||Number(installments)<1||Number(installments)>24)throw Error('Parcelas inválidas.');
  return {pagamento_metodo:method,parcelas:Number(installments),juros_parcelamento:interest,checkout_yampi:false,taxa_gateway:gateway,taxa_yampi:0,taxas:money((gateway??0)+interest),liquido_gateway:gateway===null?null:money(gross-interest-gateway),taxas_origem:gateway===null?'pendente':'informado',taxas_revisao:gateway===null?'Informe a taxa real do pagamento; o lucro ainda pode mudar.':null};
 }
 const api={money,payment,fees};if(typeof module!=='undefined'&&module.exports){module.exports=api;return;}
 root.CommerceManualSales=api;
 const el=id=>document.getElementById(id);let requestId=null,saving=false;
 const baseHTML=modalNovaVendaHTMLV9;
 modalNovaVendaHTMLV9=function(){
  const fields='<div class="modal-section-label">Origem do pagamento</div><div class="form-grid col2"><div><label for="commerce-payment-provider">Como recebeu?</label><select id="commerce-payment-provider"><option value="">Selecione</option><option value="pix_direto">Pix direto na conta</option><option value="appmax">Link de pagamento Appmax</option><option value="outro">Outro</option></select></div><div><label for="commerce-payment-reference">Identificador do pagamento</label><input id="commerce-payment-reference" maxlength="200" placeholder="ID do pedido Appmax ou E2E do Pix"></div></div><p class="form-note">O ID Appmax é obrigatório para links. No Pix direto, informe o E2E para impedir lançamentos repetidos desse pagamento. Sem identificador, confira o histórico antes de lançar. Este lançamento financeiro não altera o estoque da loja.</p>';
  return baseHTML().replace('<div class="modal-section-label">Produtos do pedido</div>',fields+'<div class="modal-section-label">Produtos do pedido</div>');
 };
 const baseFees=collectTaxasInputV108;
 collectTaxasInputV108=function(prefix,gross,canal,p){
  if(prefix!=='fee-new')return baseFees(prefix,gross,canal,p);
  return fees({gateway:el(prefix+'-gateway')?.value,interest:el(prefix+'-interest')?.value||0,method:el(prefix+'-method')?.value||'unknown',installments:el(prefix+'-installments')?.value||1},gross);
 };
 const baseOpen=abrirModalNovaVenda;
 abrirModalNovaVenda=async function(){
  await baseOpen();if(!el('commerce-payment-provider'))return;
  requestId=crypto.randomUUID();saving=false;
  if(el('v-canal'))el('v-canal').value='WhatsApp';
  if(el('fee-new-mode')){el('fee-new-mode').value='reported';el('fee-new-mode').disabled=true;}
  if(el('fee-new-gateway'))el('fee-new-gateway').disabled=false;
  if(el('fee-new-yampi')){el('fee-new-yampi').value='no';el('fee-new-yampi').parentElement.hidden=true;}
  for(const option of el('fee-new-method')?.options||[]){if(option.value==='pix')option.textContent='Pix';if(option.value==='credit_card')option.textContent='Cartão';}
  el('commerce-payment-provider').addEventListener('change',()=>{if(el('commerce-payment-provider').value==='pix_direto')el('fee-new-method').value='pix';atualizarPreviewV9();});
  atualizarPreviewV9();
 };
 addVenda=async function(){
  if(saving)return;
  try{
   if(!requestId||!el('commerce-payment-provider'))throw Error('Reabra o formulário de venda.');
   const fields=payment(el('commerce-payment-provider').value,el('commerce-payment-reference').value);
   const items=(root.__novaVendaItensV9||[]).filter(i=>i.produto_id&&Number(i.receita)>0).map(i=>{
    const quantity=Number(i.qtd);if(!Number.isInteger(quantity)||quantity<1||quantity>10000)throw Error('Informe quantidades inteiras positivas.');
    return {produto_id:i.produto_id,quantidade:quantity,receita:money(i.receita),custo_prod:money(i.custo)};
   });
   if(!items.length)throw Error('Adicione pelo menos um produto com valor de venda.');
   const state=normalizeUFV6(el('v-estado')?.value);if(!state)throw Error('Selecione o estado do pedido.');
   const gross=items.reduce((n,i)=>n+i.receita,0),name=el('v-cliente-nome').value.trim(),phone=el('v-cliente-tel').value.trim();
   const order={...fields,data:el('v-data').value||hoje(),canal:el('v-canal').value,cliente_nome:name||null,cliente_telefone:phone||null,estado:state,cidade:el('v-cidade').value.trim()||null,observacoes:el('v-obs').value.trim()||null,via_trafego:!!el('v-via-trafego').checked,frete:money(el('v-frete').value||0),custo_embalagens:money(el('v-custo-emb-v9').value||0),tem_brinde:!!el('v107-new-brinde')?.checked,custo_brinde:el('v107-new-brinde')?.checked?money(el('v107-new-brinde-valor')?.value||0):0,...collectTaxasInputV108('fee-new',gross)};
   saving=true;
   // Customer lookup is intentionally outside the financial transaction; an error
   // cannot leave an order header without its sale items.
   order.cliente_id=await upsertCliente(name,phone);
   const result=await sb.rpc('commerce_manual_sale',{p_request_id:requestId,p_order:order,p_items:items});
   if(result.error)throw result.error;
   fecharModalNovaVenda();requestId=null;await carregarTudo();
  }catch(error){
   let message=error.message||'Não foi possível salvar a venda.';
   if(error.code==='23505'||/Payment already registered/.test(message))message='Este pagamento já está no painel. Confira o pedido existente para não contar a venda duas vezes.';
   if(/different values/.test(message))message='Este formulário já foi salvo com outros valores. Confira o histórico antes de abrir uma nova venda.';
   alert(message);
  }finally{saving=false;}
 };
})(typeof window==='undefined'?{}:window);
