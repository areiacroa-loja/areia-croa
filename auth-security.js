/* Requires Supabase Auth TOTP plus the matching database/Edge Function rollout. */
(function () {
  'use strict';
  const boot = iniciarApp;
  let pending = null;
  let factorId = null;
  let checking = null;
  let submitting = false;
  let generation = 0;
  const el = id => document.getElementById(id);
  const checked = result => { if (result.error) throw result.error; return result.data; };

  function lock() {
    el('app-root').classList.add('hidden');
    el('login-screen').classList.remove('hidden');
    el('login-password-fields').hidden = true;
    el('mfa-panel').hidden = false;
  }
  function message(text) { el('mfa-message').textContent = text; }
  function clearSecret() {
    el('mfa-qr').removeAttribute('src');
    el('mfa-qr').hidden = true;
    el('mfa-secret').textContent = '';
    el('mfa-secret-box').hidden = true;
    el('mfa-code').value = '';
  }
  function login() {
    generation++;
    factorId = null;
    pending = null;
    clearSecret();
    el('app-root').classList.add('hidden');
    el('login-screen').classList.remove('hidden');
    el('login-password-fields').hidden = false;
    el('mfa-panel').hidden = true;
    el('login-senha').value = '';
  }
  function showChallenge(factors) {
    const select = el('mfa-factor');
    select.replaceChildren();
    for (const factor of factors) {
      const option = document.createElement('option');
      option.value = factor.id;
      option.textContent = factor.friendly_name || 'Aplicativo autenticador';
      select.appendChild(option);
    }
    factorId = factors[0]?.id || null;
    select.hidden = factors.length < 2;
    el('mfa-factor-label').hidden = factors.length < 2;
    el('mfa-code-box').hidden = !factorId;
    el('mfa-enroll').hidden = !!factorId;
    message(factorId ? 'Digite o código de 6 dígitos do seu aplicativo autenticador.' :
      'Proteja seu acesso com um aplicativo autenticador. Você vai precisar dele nos próximos logins.');
    if (factorId) el('mfa-code').focus();
  }
  async function gate() {
    const started = generation;
    lock();
    message('Verificando segurança do acesso…');
    try {
      const session = checked(await sb.auth.getSession()).session;
      if (!session) { login(); return false; }
      const assurance = checked(await sb.auth.mfa.getAuthenticatorAssuranceLevel());
      if (started !== generation) return false;
      if (assurance.currentLevel === 'aal2') { clearSecret(); return true; }
      const factors = checked(await sb.auth.mfa.listFactors());
      showChallenge((factors.totp || []).filter(f => f.status === 'verified'));
      return false;
    } catch (_) {
      message('Não foi possível verificar o acesso. Tente novamente ou saia e entre de novo.');
      return false;
    }
  }
  iniciarApp = function () {
    if (!checking) checking = (async () => {
      if (await gate()) {
        el('mfa-panel').hidden = true;
        await boot();
      }
    })().finally(() => { checking = null; });
    return checking;
  };
  window.iniciarAcessoSeguro = iniciarApp;

  el('mfa-factor').addEventListener('change', event => { factorId = event.target.value; });
  el('mfa-enroll').addEventListener('click', async () => {
    if (submitting) return;
    submitting = true;
    el('mfa-enroll').disabled = true;
    try {
      // Never remove a verified factor or change a password as part of setup.
      if (!pending) pending = checked(await sb.auth.mfa.enroll({
        factorType: 'totp', friendlyName: 'Painel de gestão ' + new Date().toISOString()
      }));
      factorId = pending.id;
      const qr = pending.totp.qr_code;
      if (!(qr.startsWith('data:image/svg+xml') || qr.startsWith('<svg'))) throw Error('QR inválido');
      el('mfa-qr').src = qr.startsWith('data:') ? qr : 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qr);
      el('mfa-qr').hidden = false;
      el('mfa-secret').textContent = pending.totp.secret;
      el('mfa-secret-box').hidden = false;
      el('mfa-code-box').hidden = false;
      el('mfa-enroll').hidden = true;
      message('Escaneie o QR no seu autenticador e confirme com o código de 6 dígitos. Guarde o acesso ao aplicativo para os próximos logins.');
      el('mfa-code').focus();
    } catch (_) {
      message('Não foi possível configurar o autenticador. Tente novamente. Se persistir, peça ao administrador para revisar os fatores pendentes no Supabase.');
    } finally { submitting = false; el('mfa-enroll').disabled = false; }
  });
  el('mfa-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (submitting) return;
    const code = el('mfa-code').value.trim();
    if (!factorId || !/^\d{6}$/.test(code)) { message('Digite os 6 dígitos do autenticador.'); return; }
    submitting = true;
    el('mfa-confirm').disabled = true;
    try {
      checked(await sb.auth.mfa.challengeAndVerify({ factorId, code }));
      pending = null;
      clearSecret();
      await iniciarApp();
    } catch (_) { message('Código inválido ou expirado. Confira o autenticador e tente novamente.'); }
    finally { submitting = false; el('mfa-confirm').disabled = false; }
  });
  el('mfa-retry').addEventListener('click', () => iniciarApp());
  el('mfa-exit').addEventListener('click', async () => {
    try { checked(await sb.auth.signOut()); location.reload(); }
    catch (_) { message('Não foi possível sair. Tente novamente.'); }
  });
  sb.auth.onAuthStateChange(event => {
    if (event === 'SIGNED_OUT') login();
    // Auth callbacks must finish before invoking more Auth methods.
    if (event === 'TOKEN_REFRESHED') {
      lock();
      setTimeout(() => iniciarApp(), 0);
    }
  });
})();
