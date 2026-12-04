import { loadCatalog, loadProfiles } from './catalog.js';

const API = 'https://yajix-store-api-20261204.pages.dev';
const $ = (selector) => document.querySelector(selector);
const year = $('#year');
if (year) year.textContent = new Date().getFullYear();

// Firebase ID tokens stay only in JS memory and are sent directly to the API;
// the application session itself is an HttpOnly cookie issued by the backend.
let firebaseBundlePromise;
let csrfToken = '';
let currentUser = null;
let operationId = 0;
let busy = false;
let firebaseWarmupDone = false;
const accountDialog = $('#account-dialog');
const googleLoginButton = $('#google-login');
const accountTitle = $('#account-title');
const accountMessage = $('#account-message');
const screens = {
  login: $('#login-screen'),
  profile: $('#profile-needed-screen'),
  signedIn: $('#signed-in-screen'),
};

function showScreen(name) {
  for (const [key, screen] of Object.entries(screens)) if (screen) screen.hidden = key !== name;
  if (accountTitle) accountTitle.textContent = name === 'login' ? 'Entrar' : name === 'profile' ? 'Perfil necessário' : 'Sua conta';
  clearMessage();
}
function showMessage(message, isError = true) {
  if (!accountMessage) return;
  accountMessage.textContent = message;
  accountMessage.hidden = false;
  accountMessage.dataset.kind = isError ? 'error' : 'success';
}
function clearMessage() {
  if (!accountMessage) return;
  accountMessage.textContent = '';
  accountMessage.hidden = true;
  delete accountMessage.dataset.kind;
}
function setBusy(value) {
  busy = value;
  for (const control of [$('#google-login'), $('#email-login'), $('#logout-button'), ...($('#login-form-static')?.querySelectorAll('input') || [])]) {
    if (control) control.disabled = value || (control === googleLoginButton && !firebaseWarmupDone);
  }
  accountDialog?.setAttribute('aria-busy', String(value));
}
function withTimeout(promise, milliseconds = 12000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('TIMEOUT')), milliseconds); }),
  ]).finally(() => clearTimeout(timer));
}
async function fetchTimed(url, options = {}, milliseconds = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), milliseconds);
  try { return await fetch(url, { ...options, signal:controller.signal }); }
  catch (error) { if (controller.signal.aborted) throw new Error('TIMEOUT'); throw error; }
  finally { clearTimeout(timer); }
}
async function getFirebase() {
  if (!firebaseBundlePromise) {
    firebaseBundlePromise = (async () => {
      const [appSdk, authSdk] = await Promise.all([
        import('https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js'),
      ]);
      const response = await fetchTimed(`${API}/api/auth/firebase-config`, { method:'GET', mode:'cors', credentials:'omit', cache:'no-store', headers:{ accept:'application/json' } });
      const config = await response.json().catch(() => ({}));
      if (!response.ok || !config.configured || !config.apiKey || !config.projectId || !config.authDomain) throw new Error('CONFIG');
      const app = appSdk.initializeApp({ apiKey:config.apiKey, authDomain:config.authDomain, projectId:config.projectId });
      const auth = authSdk.initializeAuth(app, { persistence:authSdk.inMemoryPersistence });
      return { auth, authSdk };
    })().catch((error) => { firebaseBundlePromise = null; throw error; });
  }
  return withTimeout(firebaseBundlePromise);
}
async function readResponse(response) {
  let result = {};
  try { result = await response.json(); } catch { /* generic error below */ }
  if (!response.ok) {
    const error = new Error(typeof result.error === 'string' ? result.error : 'Não foi possível concluir o login.');
    error.status = response.status;
    throw error;
  }
  return result;
}
function firebaseErrorMessage(error) {
  if (error?.message === 'TIMEOUT') return 'A autenticação demorou demais. Verifique a conexão e tente novamente.';
  if (error?.message === 'CONFIG') return 'O serviço de autenticação ainda não está configurado.';
  if (error?.message === 'COOKIE_BLOCKED') return 'O navegador não manteve o cookie seguro da sessão. Permita cookies para a loja e tente novamente.';
  const code = error?.code || '';
  if (code.includes('popup-closed-by-user')) return 'A janela do Google foi fechada antes de concluir o login.';
  if (code.includes('popup-blocked')) return 'O navegador bloqueou a janela do Google. Permita pop-ups e tente novamente.';
  if (code.includes('unauthorized-domain')) return 'Este domínio ainda não foi autorizado no Firebase Authentication.';
  if (code.includes('operation-not-allowed')) return 'Este método de login ainda não está habilitado no Firebase.';
  if (code.includes('user-disabled')) return 'Esta conta está desativada. Entre em contato com o suporte.';
  if (code.includes('too-many-requests')) return 'Muitas tentativas. Aguarde um pouco antes de tentar novamente.';
  if (code.includes('network-request-failed')) return 'Sem conexão com o serviço de autenticação. Verifique a internet.';
  if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) return 'E-mail ou senha incorretos. Use uma conta existente e verificada.';
  if (code.includes('email-not-verified')) return 'Este e-mail ainda não está verificado no Firebase.';
  if (error?.status === 401) return 'E-mail ainda não verificado ou sessão inválida. Verifique a conta no Firebase e tente novamente.';
  if (error?.status === 403) return 'A origem desta página não está autorizada pela API. O login só está habilitado no domínio oficial da loja.';
  if (error?.status === 429) return 'Muitas tentativas. Aguarde 15 minutos e tente novamente.';
  if (error?.status >= 500) return 'O serviço está temporariamente indisponível. Tente novamente mais tarde.';
  if (error?.message && error.status) return error.message;
  return 'Não foi possível autenticar. Confira a conexão e tente novamente.';
}
async function revokeStaleSession(token) {
  if (!token) return;
  try {
    await fetchTimed(`${API}/api/auth/user-logout`, {
      method:'POST', mode:'cors', credentials:'include', cache:'no-store',
      headers:{ 'content-type':'application/json', 'x-csrf-token':token, accept:'application/json' }, body:'{}',
    });
  } catch { /* Best effort: a cancelled operation must not keep a usable UI session. */ }
}
async function establishBackendSession(user, myOperation) {
  const idToken = await withTimeout(user.getIdToken());
  if (myOperation !== operationId) return false;
  const response = await fetchTimed(`${API}/api/auth/firebase/session`, {
    method:'POST', mode:'cors', credentials:'include', cache:'no-store',
    headers:{ 'content-type':'application/json', accept:'application/json' },
    body:JSON.stringify({ idToken }),
  });
  const result = await readResponse(response);
  if (myOperation !== operationId) {
    if (result.authenticated) await revokeStaleSession(result.csrfToken);
    return false;
  }
  if (result.needsProfile) {
    const { auth, authSdk } = await getFirebase();
    await authSdk.signOut(auth).catch(() => {});
    csrfToken = '';
    currentUser = null;
    showScreen('profile');
    return true;
  }
  if (!result.authenticated || !result.csrfToken || !result.user) throw new Error('SESSION');

  // A successful POST body does not prove the browser accepted its cross-site cookie.
  // Confirm the exact new session before reporting the user as signed in.
  const checkResponse = await fetchTimed(`${API}/api/auth/me`, {
    method:'GET', mode:'cors', credentials:'include', cache:'no-store', headers:{ accept:'application/json' },
  });
  const confirmed = await readResponse(checkResponse);
  if (myOperation !== operationId) {
    await revokeStaleSession(result.csrfToken);
    return false;
  }
  if (!confirmed.authenticated || !confirmed.csrfToken || confirmed.csrfToken !== result.csrfToken || !confirmed.user) {
    throw new Error('COOKIE_BLOCKED');
  }
  csrfToken = confirmed.csrfToken;
  currentUser = confirmed.user;
  const username = typeof confirmed.user.username === 'string' ? confirmed.user.username : 'Conta conectada';
  $('#signed-in-user').textContent = username;
  showScreen('signedIn');
  showMessage(`Login concluído como ${username}.`, false);
  return true;
}
async function runLogin(authenticate) {
  if (busy) return;
  const mine = ++operationId;
  clearMessage();
  setBusy(true);
  let authContext = null;
  try {
    const { auth, authSdk } = await getFirebase();
    authContext = { auth, authSdk };
    if (mine !== operationId) return;
    const authentication = Promise.resolve().then(() => authenticate(auth, authSdk));
    let credential;
    try { credential = await withTimeout(authentication, 120000); }
    catch (error) {
      if (error?.message === 'TIMEOUT') void authentication.then(() => {
        if (mine === operationId) return authSdk.signOut(auth);
      }).catch(() => {});
      throw error;
    }
    if (mine !== operationId) { await authSdk.signOut(auth).catch(() => {}); return; }
    const established = await establishBackendSession(credential.user, mine);
    if (!established && mine !== operationId) await authSdk.signOut(auth).catch(() => {});
  } catch (error) {
    if (authContext) void authContext.authSdk.signOut(authContext.auth).catch(() => {});
    if (mine === operationId) showMessage(firebaseErrorMessage(error));
  } finally {
    // Keep the operation lock until its asynchronous Firebase/backend work actually settles.
    setBusy(false);
  }
}

$('#login-form-static')?.addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy) return;
  const email = $('#login-email-static')?.value.trim();
  const password = $('#login-password-static')?.value;
  if (!email || !password) { showMessage('Informe o e-mail e a senha.'); return; }
  void runLogin((auth, sdk) => sdk.signInWithEmailAndPassword(auth, email, password));
});
$('#google-login')?.addEventListener('click', () => void runLogin(async (auth, sdk) => {
  const provider = new sdk.GoogleAuthProvider();
  provider.setCustomParameters({ prompt:'select_account' });
  return sdk.signInWithPopup(auth, provider);
}));
$('#return-to-login')?.addEventListener('click', () => showScreen('login'));
$('#logout-button')?.addEventListener('click', async () => {
  if (busy || !csrfToken) return;
  const mine = ++operationId;
  clearMessage();
  setBusy(true);
  try {
    const response = await fetchTimed(`${API}/api/auth/user-logout`, {
      method:'POST', mode:'cors', credentials:'include', cache:'no-store',
      headers:{ 'content-type':'application/json', 'x-csrf-token':csrfToken, accept:'application/json' }, body:'{}',
    });
    await readResponse(response);
    csrfToken = '';
    currentUser = null;
    showScreen('login');
    if (mine === operationId) showMessage('Você saiu da sua conta.', false);
    if (firebaseBundlePromise) void firebaseBundlePromise.then(({ auth, authSdk }) => authSdk.signOut(auth)).catch(() => {});
  } catch (error) {
    if (error?.status === 401) {
      csrfToken = '';
      currentUser = null;
      showScreen('login');
      if (mine === operationId) showMessage('Sua sessão expirou. Entre novamente.');
    } else if (mine === operationId) showMessage(firebaseErrorMessage(error));
  } finally { setBusy(false); }
});

const adminLink = document.querySelector('a[href="#admin"]');
const adminDialog = $('#admin-dialog');
const unavailable = 'Painel administrativo indisponível nesta cópia estática.';
adminLink?.addEventListener('click', (event) => {
  event.preventDefault();
  if (!adminDialog) return;
  if (!adminDialog.open) {
    if (typeof adminDialog.showModal === 'function') adminDialog.showModal();
    else adminDialog.setAttribute('open', '');
  }
  const message = $('#login-message');
  if (message) message.textContent = unavailable;
});
$('#close-admin')?.addEventListener('click', () => adminDialog?.close?.());
adminDialog?.addEventListener('click', (event) => { if (event.target === adminDialog) adminDialog.close?.(); });
$('#open-post')?.addEventListener('click', () => {
  if (!accountDialog) return;
  showScreen(currentUser ? 'signedIn' : 'login');
  if (!accountDialog.open) {
    if (typeof accountDialog.showModal === 'function') accountDialog.showModal();
    else accountDialog.setAttribute('open', '');
  }
  if (!currentUser) $('#login-email-static')?.focus();
});
$('#close-account')?.addEventListener('click', () => accountDialog?.close?.());
accountDialog?.addEventListener('click', (event) => { if (event.target === accountDialog) accountDialog.close?.(); });
accountDialog?.addEventListener('close', () => { operationId++; });

// Restore only the opaque backend cookie session; never persist Firebase tokens locally.
async function restoreSession() {
  const mine = operationId;
  try {
    const response = await fetchTimed(`${API}/api/auth/me`, { method:'GET', mode:'cors', credentials:'include', cache:'no-store', headers:{ accept:'application/json' } });
    if (!response.ok || mine !== operationId) return;
    const result = await response.json();
    if (!result.authenticated || !result.csrfToken || !result.user) return;
    csrfToken = result.csrfToken;
    currentUser = result.user;
    $('#signed-in-user').textContent = typeof result.user.username === 'string' ? result.user.username : 'Conta conectada';
    if (accountDialog?.open) showScreen('signedIn');
  } catch { /* Login continues to work if session restoration is unavailable. */ }
}
void restoreSession();

// Warm Firebase before the click so Google popup creation still has a user gesture.
if (googleLoginButton) {
  googleLoginButton.disabled = true;
  void getFirebase().catch(() => {}).finally(() => {
    firebaseWarmupDone = true;
    if (!busy) googleLoginButton.disabled = false;
  });
}

for (const form of document.querySelectorAll('.legacy-controls form')) form.addEventListener('submit', (event) => event.preventDefault());
for (const selector of ['#register-message', '#user-login-message', '#complete-profile-message', '#login-message', '#mod-message']) {
  const message = $(selector);
  if (message) message.textContent = unavailable;
}
const catalogList = $('#mod-list');
if (catalogList) void loadCatalog({ listElement:catalogList, countElement:$('#mod-count'), statusElement:$('#catalog-status') });
const profileList = $('#profile-list');
if (profileList) void loadProfiles({ listElement:profileList });
