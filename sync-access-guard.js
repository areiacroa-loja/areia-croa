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
