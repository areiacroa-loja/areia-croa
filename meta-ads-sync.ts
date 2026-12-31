import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const META_ACCESS_TOKEN = Deno.env.get("META_ACCESS_TOKEN") || "";
const META_AD_ACCOUNT_ID = (Deno.env.get("META_AD_ACCOUNT_ID") || "").replace(/^act_/, "");
const META_GRAPH_VERSION = Deno.env.get("META_GRAPH_VERSION") || "v26.0";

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

function isoDate(d: Date) { return d.toISOString().slice(0, 10); }
function defaultRange() {
  const until = new Date();
  const since = new Date(until);
  since.setUTCDate(since.getUTCDate() - 45);
  return { since: isoDate(since), until: isoDate(until) };
}

async function setSyncStatus(state: string, data: Record<string, unknown> = {}) {
  await sb.from("integration_sync_status").upsert({
    provider: "meta",
    status: state,
    last_sync_at: new Date().toISOString(),
    ...data,
  }, { onConflict: "provider" });
}

async function readJson(res: Response, label: string) {
  const text = await res.text();
  if (!text.trim()) throw new Error(`${label}: HTTP ${res.status} retornou resposta vazia`);
  let payload: any;
  try { payload = JSON.parse(text); }
  catch { throw new Error(`${label}: HTTP ${res.status} nÃ£o retornou JSON Â· ${text.slice(0, 300)}`); }
  if (!res.ok || payload?.error) {
    throw new Error(payload?.error?.message || `${label}: HTTP ${res.status}`);
  }
  return payload;
}

async function graphPage(pathOrUrl: string, params?: URLSearchParams) {
  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : `https://graph.facebook.com/${META_GRAPH_VERSION}/${pathOrUrl}${params ? `?${params.toString()}` : ""}`;
  const res = await fetch(url);
  return readJson(res, "Meta Graph API");
}

async function graphAll(path: string, params: URLSearchParams) {
  const out: any[] = [];
  let next: string | null = `https://graph.facebook.com/${META_GRAPH_VERSION}/${path}?${params.toString()}`;
  while (next) {
    const payload = await graphPage(next);
    out.push(...(payload?.data || []));
    next = payload?.paging?.next || null;
  }
  return out;
}

function num(v: unknown) {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function actionMetric(actions: any, aliases: string[]) {
  const arr = Array.isArray(actions) ? actions : [];
  // Escolhe a primeira variante disponÃ­vel para nÃ£o somar o mesmo evento em aliases diferentes.
  for (const alias of aliases) {
    const hit = arr.find((x: any) => String(x?.action_type || "") === alias);
    if (hit) return num(hit.value);
  }
  return 0;
}

const ACTIONS = {
  linkClick: ["link_click"],
  landingPageView: ["landing_page_view"],
  pageView: ["offsite_conversion.fb_pixel_page_view", "page_view"],
  viewContent: ["offsite_conversion.fb_pixel_view_content", "view_content", "omni_view_content"],
  addToCart: ["offsite_conversion.fb_pixel_add_to_cart", "add_to_cart", "omni_add_to_cart"],
  initiateCheckout: [
    "offsite_conversion.fb_pixel_initiate_checkout",
    "initiate_checkout",
    "initiated_checkout",
    "omni_initiated_checkout",
    "omni_initiate_checkout",
  ],
  purchase: ["offsite_conversion.fb_pixel_purchase", "purchase", "omni_purchase"],
};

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
      service: "Areia Croa Â· Meta Ads Sync Â· E-commerce",
      configured: Boolean(META_ACCESS_TOKEN && META_AD_ACCOUNT_ID),
      api_version: META_GRAPH_VERSION,
    });
  }

  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  if (!META_ACCESS_TOKEN || !META_AD_ACCOUNT_ID) {
    return json({ ok: false, error: "meta_secrets_not_configured" }, 503);
  }

  let body: any = {};
  try { body = await req.json(); } catch {}
  const fallback = defaultRange();
  const since = /^\d{4}-\d{2}-\d{2}$/.test(body?.since || "") ? body.since : fallback.since;
  const until = /^\d{4}-\d{2}-\d{2}$/.test(body?.until || "") ? body.until : fallback.until;

  await setSyncStatus("running", { last_error: null });

  try {
    // 1) Snapshot atual de TODAS as campanhas. O CRM usa effective_status para exibir somente ACTIVE.
    const campaignParams = new URLSearchParams({
      fields: "id,name,status,effective_status",
      limit: "500",
      access_token: META_ACCESS_TOKEN,
    });
    const campaigns = await graphAll(`act_${META_AD_ACCOUNT_ID}/campaigns`, campaignParams);
    const campaignMap = new Map<string, any>();
    campaigns.forEach((c: any) => c?.id && campaignMap.set(String(c.id), c));

    const { data: currentRules, error: rulesErr } = await sb
      .from("meta_campaign_classification")
      .select("campaign_id,tipo");
    if (rulesErr) throw rulesErr;
    const existingType = new Map((currentRules || []).map((r: any) => [String(r.campaign_id), r.tipo]));

    if (campaigns.length) {
      const now = new Date().toISOString();
      const campaignRows = campaigns.map((c: any) => ({
        campaign_id: String(c.id),
        campaign_name: c.name || String(c.id),
        tipo: existingType.get(String(c.id)) || "nao_classificado",
        status: c.status || null,
        effective_status: c.effective_status || null,
        last_meta_sync_at: now,
        updated_at: now,
      }));
      const { error } = await sb.from("meta_campaign_classification")
        .upsert(campaignRows, { onConflict: "campaign_id" });
      if (error) throw error;
    }

    // 2) Insights do perÃ­odo. Mantemos campanhas pausadas no histÃ³rico financeiro,
    // mas a interface poderÃ¡ esconder as que nÃ£o estÃ£o ACTIVE hoje.
    const fields = [
      "date_start", "date_stop", "account_id", "account_name",
      "campaign_id", "campaign_name", "spend", "impressions", "clicks", "reach",
      "account_currency", "actions", "action_values",
    ].join(",");

    const insightParams = new URLSearchParams({
      level: "campaign",
      time_increment: "1",
      limit: "500",
      fields,
      time_range: JSON.stringify({ since, until }),
      access_token: META_ACCESS_TOKEN,
    });
    const insights = await graphAll(`act_${META_AD_ACCOUNT_ID}/insights`, insightParams);

    const rows = insights
      .filter((r: any) => r.date_start && r.campaign_id)
      .map((r: any) => ({
        data: r.date_start,
        account_id: String(r.account_id || META_AD_ACCOUNT_ID),
        account_name: r.account_name || null,
        campaign_id: String(r.campaign_id),
        campaign_name: r.campaign_name || campaignMap.get(String(r.campaign_id))?.name || null,
        spend: num(r.spend),
        impressions: Math.round(num(r.impressions)),
        clicks: Math.round(num(r.clicks)),
        reach: Math.round(num(r.reach)),
        link_clicks: Math.round(actionMetric(r.actions, ACTIONS.linkClick)),
        landing_page_views: Math.round(actionMetric(r.actions, ACTIONS.landingPageView)),
        page_views: Math.round(actionMetric(r.actions, ACTIONS.pageView)),
        view_content: Math.round(actionMetric(r.actions, ACTIONS.viewContent)),
        add_to_cart: Math.round(actionMetric(r.actions, ACTIONS.addToCart)),
        initiate_checkout: Math.round(actionMetric(r.actions, ACTIONS.initiateCheckout)),
        purchases: Math.round(actionMetric(r.actions, ACTIONS.purchase)),
        purchase_value: actionMetric(r.action_values, ACTIONS.purchase),
        currency: r.account_currency || null,
        synced_at: new Date().toISOString(),
        raw: r,
      }));

    if (rows.length) {
      const { error } = await sb.from("meta_ads_daily")
        .upsert(rows, { onConflict: "data,account_id,campaign_id" });
      if (error) throw error;
    }

    const activeCampaigns = campaigns.filter((c: any) => c.effective_status === "ACTIVE").length;
    await setSyncStatus("success", {
      last_success_at: new Date().toISOString(),
      last_error: null,
      records: rows.length,
      metadata: {
        since,
        until,
        api_version: META_GRAPH_VERSION,
        account_id: META_AD_ACCOUNT_ID,
        campaigns: campaigns.length,
        active_campaigns: activeCampaigns,
      },
    });

    return json({
      ok: true,
      provider: "meta",
      since,
      until,
      records: rows.length,
      campaigns: campaigns.length,
      active_campaigns: activeCampaigns,
    });
  } catch (e) {
    const message = String((e as any)?.message || e);
    await setSyncStatus("error", { last_error: message });
    return json({ ok: false, provider: "meta", error: message }, 500);
  }
});
