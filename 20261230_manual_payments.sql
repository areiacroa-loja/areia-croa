-- Additive. Atomic manual bookkeeping, with existing table permissions/RLS.
begin;
alter table public.pedidos add column if not exists payment_provider text;
alter table public.pedidos add column if not exists payment_reference text;
alter table public.pedidos add column if not exists manual_request_id uuid;
alter table public.pedidos add column if not exists manual_request_payload jsonb;
create unique index if not exists pedidos_manual_request_unique on public.pedidos(manual_request_id) where manual_request_id is not null;
create unique index if not exists pedidos_payment_reference_unique on public.pedidos(payment_provider,payment_reference) where payment_reference is not null;

create or replace function public.commerce_manual_sale(p_request_id uuid,p_order jsonb,p_items jsonb)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare existing public.pedidos%rowtype; saved public.pedidos%rowtype;
 item jsonb; product public.produtos%rowtype; provider text; reference text;
 gross numeric:=0; cost numeric:=0; units integer:=0; position integer:=0;
 amount numeric; item_cost numeric; quantity integer; gateway numeric; interest numeric; field text; order_cost numeric;
 payload jsonb:=jsonb_build_object('order',p_order,'items',p_items);
begin
 if p_request_id is null or jsonb_typeof(p_order) is distinct from 'object' or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 100 then raise exception 'Invalid manual sale'; end if;
 perform pg_advisory_xact_lock(hashtextextended('manual-sale:'||p_request_id::text,0));
 select * into existing from public.pedidos where manual_request_id=p_request_id;
 if found then
  if existing.manual_request_payload is distinct from payload then raise exception 'Request already saved with different values'; end if;
  return jsonb_build_object('id',existing.id,'reference',existing.referencia,'duplicate',true);
 end if;
 provider:=p_order->>'payment_provider';reference:=nullif(trim(p_order->>'payment_reference'),'');
 if provider is null or provider not in('pix_direto','appmax','outro') then raise exception 'Choose payment origin'; end if;
 if length(reference)>200 then raise exception 'Payment reference too long'; end if;
 if provider='appmax' then
  if reference is null or reference!~'^[0-9]{1,30}$' or ltrim(reference,'0')='' then raise exception 'Appmax order ID is required'; end if;
  reference:=ltrim(reference,'0');
 elsif provider='pix_direto' then reference:=upper(reference);
 end if;
 if reference is not null and exists(select 1 from public.pedidos where payment_provider=provider and payment_reference=reference) then raise exception 'Payment already registered; open the existing order'; end if;
 if nullif(p_order->>'data','') is null or (p_order->>'data')::date>current_date+1 or nullif(trim(p_order->>'estado'),'') is null then raise exception 'Date and state are required'; end if;
 if nullif(trim(p_order->>'canal'),'') is null then raise exception 'Sales channel is required'; end if;
 if upper(trim(p_order->>'estado')) not in('AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO') then raise exception 'Invalid state'; end if;
 for item in select value from jsonb_array_elements(p_items) loop
  quantity:=(item->>'quantidade')::integer;amount:=(item->>'receita')::numeric;item_cost:=(item->>'custo_prod')::numeric;
  if quantity is null or quantity not between 1 and 10000 or amount is null or amount<=0 or amount>10000000 or item_cost is null or item_cost<0 or item_cost>10000000 then raise exception 'Invalid quantity, revenue or product cost'; end if;
  if (item->>'quantidade')::numeric<>quantity or amount<>round(amount,2) or item_cost<>round(item_cost,2) then raise exception 'Use whole quantities and monetary values with two decimals'; end if;
  select * into product from public.produtos where id=(item->>'produto_id')::uuid;
  if not found then raise exception 'Unknown or inaccessible product'; end if;
  gross:=gross+amount;cost:=cost+item_cost;units:=units+quantity;
 end loop;
 gateway:=nullif(p_order->>'taxa_gateway','')::numeric;interest:=coalesce((p_order->>'juros_parcelamento')::numeric,0);
 if (gateway is not null and (gateway<0 or gateway>gross)) or interest<0 or interest>gross then raise exception 'Invalid payment fees'; end if;
 if (gateway is not null and gateway<>round(gateway,2)) or interest<>round(interest,2) then raise exception 'Fees must have two decimals'; end if;
 if coalesce(p_order->>'taxas_origem','pendente') not in('informado','pendente') then raise exception 'Enter actual fees; automatic rates are not used for manual payments'; end if;
 foreach field in array array['frete','custo_embalagens','custo_brinde'] loop
  order_cost:=coalesce((p_order->>field)::numeric,0);
  if order_cost<0 or order_cost>10000000 or order_cost<>round(order_cost,2) then raise exception 'Invalid order cost'; end if;
 end loop;
 insert into public.pedidos(referencia,data,canal,cliente_nome,cliente_telefone,estado,cidade,receita,custo_produtos,frete,frete_manual,custo_embalagens,taxas,itens,via_trafego,tem_brinde,custo_brinde,status,origem_dados,observacoes,pagamento_metodo,parcelas,juros_parcelamento,taxa_gateway,taxa_yampi,checkout_yampi,taxas_origem,taxas_revisao,payment_provider,payment_reference,manual_request_id,manual_request_payload)
 values('MANUAL-'||p_request_id::text,(p_order->>'data')::date,p_order->>'canal',nullif(trim(p_order->>'cliente_nome'),''),nullif(trim(p_order->>'cliente_telefone'),''),upper(trim(p_order->>'estado')),nullif(trim(p_order->>'cidade'),''),gross,cost,coalesce((p_order->>'frete')::numeric,0),coalesce((p_order->>'frete')::numeric,0),coalesce((p_order->>'custo_embalagens')::numeric,0),coalesce(gateway,0)+interest,units,coalesce((p_order->>'via_trafego')::boolean,false),coalesce((p_order->>'tem_brinde')::boolean,false),coalesce((p_order->>'custo_brinde')::numeric,0),'pago','CRM manual',nullif(trim(p_order->>'observacoes'),''),p_order->>'pagamento_metodo',greatest(1,coalesce((p_order->>'parcelas')::integer,1)),interest,gateway,0,false,case when gateway is null then 'pendente' else 'informado' end,case when gateway is null then 'Taxa do pagamento ainda não informada; lucro sujeito à revisão.' else null end,provider,reference,p_request_id,payload) returning * into saved;
 for item in select value from jsonb_array_elements(p_items) loop
  position:=position+1;select * into product from public.produtos where id=(item->>'produto_id')::uuid;
  insert into public.vendas(data,produto_id,produto_nome,canal,obs,receita,custo_prod,custo_emb,frete,taxa,anuncio,cliente_id,estado,cidade,via_trafego,pedido_id,pedido_ref,origem_ref,quantidade,item_ordem,itens_no_pedido)
  values(saved.data,product.id,product.nome,saved.canal,saved.observacoes,(item->>'receita')::numeric,(item->>'custo_prod')::numeric,0,0,case when position=1 then saved.taxas else 0 end,0,nullif(p_order->>'cliente_id','')::uuid,saved.estado,saved.cidade,saved.via_trafego,saved.id,saved.referencia,'MANUAL:'||p_request_id::text||':'||position,(item->>'quantidade')::integer,position,jsonb_array_length(p_items));
 end loop;
 perform public.ac_recalcular_pedido_v94(saved.id);
 return jsonb_build_object('id',saved.id,'reference',saved.referencia,'duplicate',false);
end $$;
revoke all on function public.commerce_manual_sale(uuid,jsonb,jsonb) from public,anon;
grant execute on function public.commerce_manual_sale(uuid,jsonb,jsonb) to authenticated,service_role;
commit;
