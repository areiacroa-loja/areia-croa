import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const YAMPI_ALIAS = (Deno.env.get("YAMPI_ALIAS") || "").trim();
const YAMPI_USER_TOKEN = (Deno.env.get("YAMPI_USER_TOKEN") || "").trim();
const YAMPI_USER_SECRET_KEY = (Deno.env.get("YAMPI_USER_SECRET_KEY") || "").trim();

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "content-type": "application/json; charset=utf-8" },
  });
}

function money(v) {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function integer(v) {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
}

function norm(v) {
  return String(v ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function asArray(v) {
  if (Array.isArray(v)) return v;
  if (Array.isArray(v?.data)) return v.data;
  if (v?.data && typeof v.data === "object") return [v.data];
  if (v && typeof v === "object") return [v];
  return [];
}

function firstImageUrl(product) {
  const candidates = [
    product?.firstImage?.data,
    product?.first_image?.data,
    product?.firstImage,
    product?.first_image,
    ...(asArray(product?.images)),
  ].filter(Boolean);

  for (const img of candidates) {
    const url =
      img?.url ||
      img?.src ||
      img?.cdn_url ||
      img?.image_url ||
      img?.large_url ||
      img?.original_url ||
      null;
    if (url) return String(url);
  }
  return null;
}

function variationLabel(sku) {
  const vars = asArray(sku?.variations);
  const values = vars
    .map((v) => v?.value || v?.name || "")
    .filter(Boolean)
    .map(String);
  return values.join(" / ");
}

function displayTitle(product, sku, skuCount) {
  const title = String(sku?.title || "").trim();
  if (title) return title;
  const base = String(product?.name || `Produto Yampi ${product?.id || ""}`).trim();
  const variation = variationLabel(sku);
  if (variation) return `${base} Â· ${variation}`;
  if (skuCount > 1 && sku?.sku) return `${base} Â· ${sku.sku}`;
  return base;
}

function skuCode(sku, product) {
  return String(sku?.sku || sku?.erp_id || product?.sku || "").trim() || null;
}

function skuPrice(sku) {
  const discount = money(sku?.price_discount);
  const sale = money(sku?.price_sale);
  return discount > 0 ? discount : sale;
}

function isSkuActive(product, sku) {
  return product?.active !== false && sku?.blocked_sale !== true;
}

function paginationOf(payload) {
  return payload?.meta?.pagination || payload?.meta?.meta?.pagination || null;
}

async function yampiGet(path, params = {}) {
  const url = new URL(`https://api.dooki.com.br/v2/${encodeURIComponent(YAMPI_ALIAS)}${path}`);
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  });

  const res = await fetch(url, {
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json",
      "User-Token": YAMPI_USER_TOKEN,
      "User-Secret-Key": YAMPI_USER_SECRET_KEY,
    },
  });

  const text = await res.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch {}

  if (!res.ok) {
    const detail =
      payload?.message ||
      payload?.error ||
      payload?.errors ||
      text.slice(0, 350) ||
      `HTTP ${res.status}`;
    throw new Error(`Yampi ${res.status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  }

  if (!payload) throw new Error(`Yampi retornou resposta vazia em ${path}`);
  return payload;
}

async function syncStatus(state, data = {}) {
  try {
    await sb.from("integration_sync_status").upsert({
      provider: "yampi_catalog",
      status: state,
      last_sync_at: new Date().toISOString(),
      ...data,
    }, { onConflict: "provider" });
  } catch (_) {}
}

async function fetchAllProducts() {
  const all = [];
  let page = 1;
  let totalPages = 1;

  do {
    const payload = await yampiGet("/catalog/products", {
      include: "skus,images,firstImage",
      skipCache: "true",
      limit: "50",
      page: String(page),
    });
    all.push(...asArray(payload?.data));
    const pag = paginationOf(payload);
    totalPages = Math.max(1, Number(pag?.total_pages || 1));
    page += 1;
  } while (page <= totalPages);

  return all;
}

async function fetchOneProduct(productId) {
  const payload = await yampiGet(`/catalog/products/${encodeURIComponent(String(productId))}`, {
    include: "skus,images,firstImage",
    skipCache: "true",
  });
  const p = asArray(payload?.data)[0];
  if (!p) throw new Error(`Produto Yampi ${productId} nÃ£o encontrado`);
  return p;
}

async function ensureSkus(product) {
  let skus = asArray(product?.skus);
  if (skus.length) return skus;

  const payload = await yampiGet(
    `/catalog/products/${encodeURIComponent(String(product.id))}/skus`,
    { skipCache: "true", limit: "100" },
  );
  skus = asArray(payload?.data);

  // Produto simples pode expor dados no nÃ­vel do prÃ³prio produto.
  if (!skus.length && product?.id) {
    skus = [{
      id: product?.image_reference_sku_id || product?.id,
      product_id: product.id,
      sku: product?.sku || null,
      title: product?.name || null,
      price_sale: product?.price || product?.price_sale || 0,
      price_discount: product?.price_discount || 0,
      price_cost: product?.price_cost || 0,
      total_in_stock: product?.total_in_stock || 0,
      stock_status: integer(product?.total_in_stock) > 0 ? "in_stock" : "out_of_stock",
      blocked_sale: false,
      variations: [],
    }];
  }
  return skus;
}

async function loadLocalProducts() {
  const { data, error } = await sb
    .from("produtos")
    .select("id,nome,custo,preco,estoque,yampi_product_id,yampi_sku_id,sku,ativo,origem_catalogo,imagem_url")
    .limit(10000);
  if (error) throw error;
  return data || [];
}

function findLocalMatch(existing, product, sku, skuCount) {
  const sid = Number(sku?.id || 0);
  if (sid) {
    const byId = existing.find((p) => Number(p.yampi_sku_id || 0) === sid);
    if (byId) return byId;
  }

  const code = skuCode(sku, product);
  if (code) {
    const bySku = existing.find((p) => String(p.sku || "").trim().toLowerCase() === code.toLowerCase());
    if (bySku) return bySku;
  }

  const titleNorm = norm(displayTitle(product, sku, skuCount));
  if (titleNorm) {
    const byTitle = existing.find((p) =>
      !p.yampi_sku_id && norm(p.nome) === titleNorm
    );
    if (byTitle) return byTitle;
  }

  if (skuCount === 1) {
    const productNorm = norm(product?.name);
    const byProductName = existing.find((p) =>
      !p.yampi_sku_id && productNorm && norm(p.nome) === productNorm
    );
    if (byProductName) return byProductName;
  }

  return null;
}

async function syncProducts(products, fullSync) {
  const now = new Date().toISOString();
  const local = await loadLocalProducts();
  const seenProductIds = new Set();
  const seenSkuIds = new Set();
  let created = 0;
  let updated = 0;
  let skuCountTotal = 0;

  for (const product of products) {
    const productId = Number(product?.id || 0);
    if (!productId) continue;
    seenProductIds.add(productId);

    const skus = await ensureSkus(product);
    skuCountTotal += skus.length;
    const imageUrl = firstImageUrl(product);
    const productActive = product?.active !== false;
    const firstSku = skus[0] || {};
    const productStock = skus.length
      ? skus.reduce((sum, s) => sum + integer(s?.total_in_stock), 0)
      : integer(product?.total_in_stock);

    const catalogRow = {
      yampi_product_id: productId,
      nome: product?.name || `Produto Yampi ${productId}`,
      ativo: productActive,
      sku: product?.sku || skuCode(firstSku, product),
      preco: skuPrice(firstSku),
      custo: money(firstSku?.price_cost),
      estoque: productStock,
      slug: product?.slug || null,
      imagem_url: imageUrl,
      total_skus: skus.length,
      estoque_total: productStock,
      updated_at_yampi: product?.updated_at?.date || null,
      payload: product,
      synced_at: now,
    };

    const { error: catErr } = await sb
      .from("yampi_catalog")
      .upsert(catalogRow, { onConflict: "yampi_product_id" });
    if (catErr) throw catErr;

    for (const sku of skus) {
      const skuId = Number(sku?.id || 0);
      if (!skuId) continue;
      seenSkuIds.add(skuId);

      const code = skuCode(sku, product);
      const title = displayTitle(product, sku, skus.length);
      const price = skuPrice(sku);
      const costYampi = money(sku?.price_cost);
      const stock = integer(sku?.total_in_stock);
      const active = isSkuActive(product, sku);
      const variations = asArray(sku?.variations);

      const skuRow = {
        yampi_sku_id: skuId,
        yampi_product_id: productId,
        sku: code,
        titulo: title,
        barcode: sku?.barcode || null,
        ativo: active,
        bloqueado_venda: sku?.blocked_sale === true,
        preco_custo: costYampi,
        preco_venda: money(sku?.price_sale),
        preco_desconto: money(sku?.price_discount),
        estoque: stock,
        stock_status: sku?.stock_status || null,
        variacoes: variations,
        imagem_url: imageUrl,
        payload: sku,
        synced_at: now,
      };

      const { error: skuErr } = await sb
        .from("yampi_catalog_skus")
        .upsert(skuRow, { onConflict: "yampi_sku_id" });
      if (skuErr) throw skuErr;

      let match = findLocalMatch(local, product, sku, skus.length);
      const localRow = {
        nome: title,
        custo: costYampi > 0 ? costYampi : money(match?.custo),
        preco: price > 0 ? price : money(match?.preco),
        estoque: stock,
        yampi_product_id: productId,
        yampi_sku_id: skuId,
        sku: code,
        ativo: active,
        origem_catalogo: "yampi",
        imagem_url: imageUrl,
        yampi_variacoes: variations,
        yampi_payload: sku,
        yampi_synced_at: now,
      };

      if (match) {
        const { error } = await sb.from("produtos").update(localRow).eq("id", match.id);
        if (error) throw error;
        Object.assign(match, localRow);
        updated += 1;
      } else {
        const { data: inserted, error } = await sb
          .from("produtos")
          .insert(localRow)
          .select("id,nome,custo,preco,estoque,yampi_product_id,yampi_sku_id,sku,ativo,origem_catalogo,imagem_url")
          .single();
        if (error) throw error;
        local.push(inserted);
        created += 1;
      }
    }
  }

  if (fullSync && products.length) {
    // SÃ³ desativa itens Yampi que realmente desapareceram depois que TODAS as pÃ¡ginas foram lidas.
    const mapped = local.filter((p) => p.origem_catalogo === "yampi" && p.yampi_sku_id);
    const staleLocalIds = mapped
      .filter((p) => !seenSkuIds.has(Number(p.yampi_sku_id)))
      .map((p) => p.id);
    for (let i = 0; i < staleLocalIds.length; i += 200) {
      const ids = staleLocalIds.slice(i, i + 200);
      if (!ids.length) continue;
      const { error } = await sb
        .from("produtos")
        .update({ ativo: false, estoque: 0, yampi_synced_at: now })
        .in("id", ids);
      if (error) throw error;
    }

    const { data: allSkuRows, error: skuReadErr } = await sb
      .from("yampi_catalog_skus")
      .select("yampi_sku_id")
      .limit(20000);
    if (skuReadErr) throw skuReadErr;
    const staleSkuIds = (allSkuRows || [])
      .map((x) => Number(x.yampi_sku_id))
      .filter((id) => id && !seenSkuIds.has(id));
    for (let i = 0; i < staleSkuIds.length; i += 200) {
      const ids = staleSkuIds.slice(i, i + 200);
      if (!ids.length) continue;
      const { error } = await sb
        .from("yampi_catalog_skus")
        .update({ ativo: false, estoque: 0, synced_at: now })
        .in("yampi_sku_id", ids);
      if (error) throw error;
    }

    const { data: allProductRows, error: prodReadErr } = await sb
      .from("yampi_catalog")
      .select("yampi_product_id")
      .limit(10000);
    if (prodReadErr) throw prodReadErr;
    const staleProductIds = (allProductRows || [])
      .map((x) => Number(x.yampi_product_id))
      .filter((id) => id && !seenProductIds.has(id));
    for (let i = 0; i < staleProductIds.length; i += 200) {
      const ids = staleProductIds.slice(i, i + 200);
      if (!ids.length) continue;
      const { error } = await sb
        .from("yampi_catalog")
        .update({ ativo: false, estoque: 0, estoque_total: 0, synced_at: now })
        .in("yampi_product_id", ids);
      if (error) throw error;
    }
  }

  return {
    products: seenProductIds.size,
    skus: seenSkuIds.size,
    created,
    updated,
  };
}

// Embedded verbatim in each standalone sync function. No new credentials.
async function requireSyncMfa(req, client, serviceKey) {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (serviceKey && [token, req.headers.get('apikey')].includes(serviceKey)) return null;
  if (!token) return 401;
  try {
    const identity = await client.auth.getUser(token);
    if (identity.error || !identity.data?.user) return 401;
    const verified = await client.auth.getClaims(token);
    if (verified.error || verified.data?.claims?.sub !== identity.data.user.id) return 401;
    return verified.data.claims.aal === 'aal2' ? null : 403;
  } catch (_) { return 401; }
}

Deno.serve(async (req) => {
  if (req.method === "POST") {
    const denied = await requireSyncMfa(req, sb, SUPABASE_SERVICE_ROLE_KEY);
    if (denied) return json({ok:false,error:denied===403?"mfa_required":"login_required"},denied);
  }
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  if (req.method === "GET") {
    return json({
      ok: true,
      service: "Areia Croa Â· Yampi Catalog Sync",
      configured: Boolean(YAMPI_ALIAS && YAMPI_USER_TOKEN && YAMPI_USER_SECRET_KEY),
      alias: YAMPI_ALIAS || null,
    });
  }

  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);

  if (!YAMPI_ALIAS || !YAMPI_USER_TOKEN || !YAMPI_USER_SECRET_KEY) {
    return json({ ok: false, error: "yampi_secrets_not_configured" }, 503);
  }

  let body: any = {};
  try { body = await req.json(); } catch {}

  const productId = Number(body?.product_id || 0) || null;
  await syncStatus("running", { last_error: null });

  try {
    const products = productId ? [await fetchOneProduct(productId)] : await fetchAllProducts();
    const result = await syncProducts(products, !productId);

    const metadata = {
      mode: productId ? "single_product" : "full_catalog",
      product_id: productId,
      alias: YAMPI_ALIAS,
      products: result.products,
      skus: result.skus,
      local_created: result.created,
      local_updated: result.updated,
    };

    await syncStatus("success", {
      last_success_at: new Date().toISOString(),
      last_error: null,
      records: result.skus,
      metadata,
    });

    return json({
      ok: true,
      provider: "yampi_catalog",
      ...metadata,
    });
  } catch (e) {
    const message = String(e?.message || e);
    await syncStatus("error", { last_error: message });
    console.error("Yampi catalog sync error", e);
    return json({ ok: false, provider: "yampi_catalog", error: message }, 500);
  }
});
