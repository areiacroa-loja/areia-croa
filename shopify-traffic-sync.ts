import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function normalizeShop(raw: string) {
  let shop = (raw || "").trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .replace(/\.+$/, "");
  if (shop && !shop.endsWith(".myshopify.com")) shop += ".myshopify.com";
  return shop;
}

const SHOPIFY_SHOP = normalizeShop(Deno.env.get("SHOPIFY_SHOP") || "");
const SHOPIFY_ACCESS_TOKEN = (Deno.env.get("SHOPIFY_ACCESS_TOKEN") || "").trim();
const SHOPIFY_CLIENT_ID = (Deno.env.get("SHOPIFY_CLIENT_ID") || "").trim();
const SHOPIFY_CLIENT_SECRET = (Deno.env.get("SHOPIFY_CLIENT_SECRET") || "").trim();
const SHOPIFY_API_VERSION = (Deno.env.get("SHOPIFY_API_VERSION") || "2026-07").trim();

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "content-type": "application/json; charset=utf-8" },
  });

function isoDate(d: Date) {
  return d.toISOString().slice(0, 10);
}

function defaultRange() {
  const until = new Date();
  const since = new Date(until);
  since.setUTCDate(since.getUTCDate() - 45);
  return { since: isoDate(since), until: isoDate(until) };
}

async function syncStatus(state: string, data: Record<string, unknown> = {}) {
  await sb.from("integration_sync_status").upsert({
    provider: "shopify",
    status: state,
    last_sync_at: new Date().toISOString(),
    ...data,
  }, { onConflict: "provider" });
}

async function readJsonSafe(res: Response, label: string) {
  const text = await res.text();
  if (!text.trim()) {
    throw new Error(
      `${label}: HTTP ${res.status} retornou resposta vazia. URL final: ${res.url}`
    );
  }

  try {
    return JSON.parse(text);
  } catch {
    const sample = text.replace(/\s+/g, " ").slice(0, 350);
    throw new Error(
      `${label}: HTTP ${res.status} nÃ£o retornou JSON. Resposta: ${sample}`
    );
  }
}

async function getToken() {
  if (SHOPIFY_ACCESS_TOKEN) return SHOPIFY_ACCESS_TOKEN;

  if (!SHOPIFY_CLIENT_ID || !SHOPIFY_CLIENT_SECRET) {
    throw new Error(
      "Credenciais ausentes. Configure SHOPIFY_CLIENT_ID e SHOPIFY_CLIENT_SECRET."
    );
  }

  const tokenUrl = `https://${SHOPIFY_SHOP}/admin/oauth/access_token`;
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: SHOPIFY_CLIENT_ID,
    client_secret: SHOPIFY_CLIENT_SECRET,
  });

  const res = await fetch(tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Accept": "application/json",
    },
    body,
    redirect: "follow",
  });

  const payload = await readJsonSafe(res, "AutenticaÃ§Ã£o Shopify");

  if (!res.ok || !payload?.access_token) {
    const detail =
      payload?.error_description ||
      payload?.error ||
      payload?.errors ||
      JSON.stringify(payload);
    throw new Error(`AutenticaÃ§Ã£o Shopify falhou: HTTP ${res.status} Â· ${detail}`);
  }

  return payload.access_token as string;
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
      service: "Areia Croa Â· Shopify Traffic Sync",
      configured: Boolean(
        SHOPIFY_SHOP &&
        (SHOPIFY_ACCESS_TOKEN || (SHOPIFY_CLIENT_ID && SHOPIFY_CLIENT_SECRET))
      ),
      api_version: SHOPIFY_API_VERSION,
      shop: SHOPIFY_SHOP || null,
    });
  }

  if (req.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  if (!SHOPIFY_SHOP) {
    return json({ ok: false, error: "SHOPIFY_SHOP_not_configured" }, 503);
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {}

  const fallback = defaultRange();
  const since =
    /^\d{4}-\d{2}-\d{2}$/.test(body?.since || "") ? body.since : fallback.since;
  const until =
    /^\d{4}-\d{2}-\d{2}$/.test(body?.until || "") ? body.until : fallback.until;

  await syncStatus("running", { last_error: null });

  try {
    const token = await getToken();

    const shopifyql = `FROM sessions
SHOW sessions, sessions_with_cart_additions, sessions_that_reached_checkout, sessions_that_completed_checkout
TIMESERIES day
SINCE ${since} UNTIL ${until}
ORDER BY day ASC`;

    const gql = `
      query TrafficReport($query: String!) {
        shopifyqlQuery(query: $query) {
          tableData {
            columns { name dataType displayName }
            rows
          }
          parseErrors
        }
      }`;

    const apiUrl =
      `https://${SHOPIFY_SHOP}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`;

    const res = await fetch(apiUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "X-Shopify-Access-Token": token,
      },
      body: JSON.stringify({
        query: gql,
        variables: { query: shopifyql },
      }),
    });

    const payload = await readJsonSafe(res, "GraphQL Shopify");

    if (!res.ok) {
      throw new Error(
        `GraphQL Shopify falhou: HTTP ${res.status} Â· ${JSON.stringify(payload).slice(0, 700)}`
      );
    }

    if (payload?.errors?.length) {
      throw new Error(
        `GraphQL Shopify: ${payload.errors.map((x: any) => x.message).join(" | ")}`
      );
    }

    const result = payload?.data?.shopifyqlQuery;

    if (result?.parseErrors?.length) {
      throw new Error(`ShopifyQL: ${result.parseErrors.join(" | ")}`);
    }

    const rowsRaw = result?.tableData?.rows || [];
    const rows = rowsRaw
      .filter((r: any) => r?.day)
      .map((r: any) => ({
        data: String(r.day).slice(0, 10),
        sessions: Number(r.sessions || 0),
        sessions_with_cart_additions: Number(r.sessions_with_cart_additions || 0),
        sessions_that_reached_checkout: Number(r.sessions_that_reached_checkout || 0),
        sessions_that_completed_checkout: Number(r.sessions_that_completed_checkout || 0),
        synced_at: new Date().toISOString(),
        raw: r,
      }));

    if (rows.length) {
      const { error } = await sb
        .from("shopify_traffic_daily")
        .upsert(rows, { onConflict: "data" });
      if (error) throw error;
    }

    await syncStatus("success", {
      last_success_at: new Date().toISOString(),
      last_error: null,
      records: rows.length,
      metadata: {
        since,
        until,
        shop: SHOPIFY_SHOP,
        api_version: SHOPIFY_API_VERSION,
      },
    });

    return json({
      ok: true,
      provider: "shopify",
      since,
      until,
      records: rows.length,
    });
  } catch (e) {
    const message = String((e as any)?.message || e);
    await syncStatus("error", { last_error: message });
    return json(
      {
        ok: false,
        provider: "shopify",
        error: message,
        shop: SHOPIFY_SHOP,
        api_version: SHOPIFY_API_VERSION,
      },
      500
    );
  }
});
