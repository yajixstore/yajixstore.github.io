import { loadCatalog, loadProfiles } from './catalog-v2.js';
import { initCatalogSearch } from './catalog-search-v1.js';

const API = 'https://yajix-store-api-20261204.pages.dev';
const $ = (selector) => document.querySelector(selector);
const year = $('#year');
if (year) year.textContent = new Date().getFullYear();

// Firebase ID tokens stay only in JS memory and are sent directly to the API;
// the application session itself is an HttpOnly cookie issued by the backend.
let firebaseBundlePromise;
let csrfToken = '';
let currentUser = null;
let pendingProfileUser = null;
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
  if (accountTitle) accountTitle.textContent = name === 'login' ? 'Entrar' : name === 'profile' ? 'Conclua seu perfil' : 'Sua conta';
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

function displayProfile(user) {
  const username = typeof user?.username === 'string' && user.username.trim() ? user.username.trim() : '';
  const followers = Number(user?.followers);
  const following = Number(user?.following);
  const validCount = (value) => Number.isFinite(value) && value >= 0 ? String(Math.floor(value)) : '—';
  const name = document.querySelector('[data-profile-field="username"]');
  const state = document.querySelector('[data-profile-state="session"]');
  const note = document.querySelector('[data-profile-field="note"]');
  const avatar = document.querySelector('[data-profile-field="avatar"]');
  const logout = $('#ys-ui-logout');
  if (name) name.textContent = username || 'Entre para ver seu perfil';
  if (state) state.textContent = user ? 'Sessão ativa' : 'Entre para acessar';
  if (note) note.textContent = username ? 'Nome e contagem de seguidores carregados da sessão da API.' : 'Faça login para carregar os dados da sua conta.';
  const followerCount = document.querySelector('[data-profile-field="followers"]');
  const followingCount = document.querySelector('[data-profile-field="following"]');
  if (followerCount) followerCount.textContent = username ? validCount(followers) : '—';
  if (followingCount) followingCount.textContent = username ? validCount(following) : '—';
  if (avatar) avatar.setAttribute('aria-label', 'Foto de perfil indisponível: a API publicada ainda não oferece suporte a fotos.');
  const logoutRow = $('#ys-ui-logout-row');
  if (logoutRow) logoutRow.hidden = !user;
  if (logout) logout.disabled = !user || busy;
  const status = $('#ys-ui-status');
  if (status && !username) status.textContent = 'Entre para carregar seu perfil da API. Publicações, fotos e privacidade ainda não são suportadas.';
  else if (status && username) status.textContent = 'Dados básicos e seguidores carregados da sessão da API. Publicações, fotos e privacidade não são oferecidas pela API publicada.';
}
function profileStatus(message) {
  const status = $('#ys-ui-status');
  if (status) status.textContent = message;
}
function openAccount() {
  if (!accountDialog) return;
  showScreen(currentUser ? 'signedIn' : 'login');
  if (!accountDialog.open) {
    if (typeof accountDialog.showModal === 'function') accountDialog.showModal();
    else accountDialog.setAttribute('open', '');
  }
  if (!currentUser) $('#login-email-static')?.focus();
}
function setBusy(value) {
  busy = value;
  for (const control of [$('#google-login'), $('#email-login'), $('#logout-button'), $('#ys-ui-logout'), $('#complete-profile-submit'), ...($('#login-form-static')?.querySelectorAll('input') || []), ...($('#complete-profile-form')?.querySelectorAll('input') || [])]) {
    if (control) control.disabled = value || (control === googleLoginButton && !firebaseWarmupDone);
  }
  if ($('#ys-ui-logout')) $('#ys-ui-logout').disabled = value || !currentUser;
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
      const auth = authSdk.initializeAuth(app, { persistence:authSdk.inMemoryPersistence, popupRedirectResolver:authSdk.browserPopupRedirectResolver });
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
  if (error?.message === 'PROFILE_GOOGLE_ONLY') return 'Esta conta ainda não tem perfil. Use Continuar com Google para concluir o primeiro acesso.';
  if (error?.message === 'GOOGLE_REQUIRED') return 'A criação do perfil exige autenticação com Google. Tente novamente por esse botão.';
  if (error?.message === 'UNVERIFIED_PROFILE') return 'O Google não confirmou um e-mail verificado para esta conta. Nenhum perfil foi criado.';
  if (error?.message === 'TIMEOUT') return 'A autenticação demorou demais. Verifique a conexão e tente novamente.';
  if (error?.message === 'CONFIG') return 'O serviço de autenticação ainda não está configurado.';
  if (error?.message === 'COOKIE_BLOCKED') return 'O navegador não manteve o cookie seguro da sessão. Permita cookies para a loja e tente novamente.';
  const code = error?.code || '';
  if (code.includes('argument-error') || code.includes('internal-error')) return 'O login Google encontrou um erro de configuração. Informe o suporte.';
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
async function establishBackendSession(user, myOperation, allowProfileCreation = false) {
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
    if (!allowProfileCreation) throw Object.assign(new Error('PROFILE_GOOGLE_ONLY'), { status: 409 });
    if (user.emailVerified !== true || typeof user.email !== 'string' || !user.email.trim()) throw new Error('UNVERIFIED_PROFILE');
    pendingProfileUser = user;
    csrfToken = '';
    currentUser = null;
    $('#profile-email').textContent = user.email.trim();
    const usernameInput = $('#profile-username');
    if (usernameInput) usernameInput.value = '';
    showScreen('profile');
    usernameInput?.focus();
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
  displayProfile(currentUser);
  const username = typeof confirmed.user.username === 'string' ? confirmed.user.username : 'Conta conectada';
  $('#signed-in-user').textContent = username;
  showScreen('signedIn');
  showMessage(`Login concluído como ${username}.`, false);
  return true;
}
function profileErrorMessage(error) {
  if (error?.status === 409 && /nome de usuário|username/i.test(error.message || '')) return 'Esse nome de usuário já está em uso. Escolha outro.';
  if (error?.status === 409) return 'Esta conta já tem um perfil ou não pôde ser vinculada. Cancele e entre novamente com Google.';
  if (error?.status === 400) return 'Nome inválido. Use de 3 a 24 letras, números ou _.';
  return firebaseErrorMessage(error);
}
async function adoptCompletedSession(result, myOperation, expectedCsrf, expectedUsername) {
  if (myOperation !== operationId) {
    if (result?.authenticated) await revokeStaleSession(result.csrfToken);
    return false;
  }
  if (!result?.authenticated || !result.csrfToken || !result.user) throw new Error('SESSION');
  if (expectedUsername && result.user.username !== expectedUsername) throw new Error('SESSION');
  const response = await fetchTimed(`${API}/api/auth/me`, {
    method:'GET', mode:'cors', credentials:'include', cache:'no-store', headers:{ accept:'application/json' },
  });
  const confirmed = await readResponse(response);
  if (myOperation !== operationId) {
    await revokeStaleSession(result.csrfToken);
    return false;
  }
  if (!confirmed.authenticated || !confirmed.csrfToken || confirmed.csrfToken !== (expectedCsrf || result.csrfToken) || !confirmed.user || (expectedUsername && confirmed.user.username !== expectedUsername)) throw new Error('COOKIE_BLOCKED');
  csrfToken = confirmed.csrfToken;
  currentUser = confirmed.user;
  displayProfile(currentUser);
  pendingProfileUser = null;
  const username = typeof confirmed.user.username === 'string' ? confirmed.user.username : 'Conta conectada';
  $('#signed-in-user').textContent = username;
  $('#profile-username').value = '';
  showScreen('signedIn');
  showMessage(`Perfil concluído. Login realizado como ${username}.`, false);
  if (firebaseBundlePromise) void firebaseBundlePromise.then(({ auth, authSdk }) => authSdk.signOut(auth)).catch(() => {});
  return true;
}
async function tryRecoverCompletedSession(myOperation, expectedUsername) {
  try {
    const response = await fetchTimed(`${API}/api/auth/me`, {
      method:'GET', mode:'cors', credentials:'include', cache:'no-store', headers:{ accept:'application/json' },
    });
    const result = await readResponse(response);
    if (myOperation !== operationId || !result.authenticated || !result.csrfToken || result.user?.username !== expectedUsername) return false;
    return await adoptCompletedSession(result, myOperation, result.csrfToken, expectedUsername);
  } catch { return false; }
}
$('#complete-profile-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  const user = pendingProfileUser;
  const username = $('#profile-username')?.value.trim() || '';
  if (!user || user.emailVerified !== true || !user.email) { showMessage('Entre novamente com uma conta Google verificada.'); return; }
  if (!/^[A-Za-z0-9_]{3,24}$/.test(username)) { showMessage('Use um nome de 3 a 24 letras, números ou _.'); $('#profile-username')?.focus(); return; }
  const mine = ++operationId;
  clearMessage();
  setBusy(true);
  try {
    const idToken = await withTimeout(user.getIdToken());
    if (mine !== operationId) return;
    let response;
    try {
      response = await fetchTimed(`${API}/api/auth/firebase/complete-profile`, {
        method:'POST', mode:'cors', credentials:'include', cache:'no-store',
        headers:{ 'content-type':'application/json', accept:'application/json' },
        body:JSON.stringify({ idToken, username }),
      });
    } catch (error) {
      if (mine !== operationId) return;
      if (await tryRecoverCompletedSession(mine, username)) return;
      throw error;
    }
    const result = await readResponse(response);
    await adoptCompletedSession(result, mine, result.csrfToken, username);
  } catch (error) {
    if (mine === operationId) showMessage(profileErrorMessage(error));
  } finally { setBusy(false); }
});
function cancelPendingProfile() {
  const pending = pendingProfileUser;
  const requestInFlight = busy;
  operationId++;
  pendingProfileUser = null;
  $('#profile-username').value = '';
  $('#profile-email').textContent = '';
  showScreen('login');
  if (pending && firebaseBundlePromise) void firebaseBundlePromise.then(({ auth, authSdk }) => authSdk.signOut(auth)).catch(() => {});
  showMessage(requestInFlight
    ? 'Fluxo cancelado nesta tela. Se o envio já chegou ao servidor, o perfil pode ter sido criado; tente entrar com Google novamente.'
    : 'Primeiro acesso cancelado. Nenhum perfil foi enviado.', false);
}
async function runLogin(authenticate, allowProfileCreation = false) {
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
    if (allowProfileCreation && credential?.providerId !== 'google.com') throw new Error('GOOGLE_REQUIRED');
    const established = await establishBackendSession(credential.user, mine, allowProfileCreation);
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
}, true));
$('#return-to-login')?.addEventListener('click', cancelPendingProfile);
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
    displayProfile(null);
    showScreen('login');
    if (mine === operationId) showMessage('Você saiu da sua conta.', false);
    if (firebaseBundlePromise) void firebaseBundlePromise.then(({ auth, authSdk }) => authSdk.signOut(auth)).catch(() => {});
  } catch (error) {
    if (error?.status === 401) {
      csrfToken = '';
      currentUser = null;
      displayProfile(null);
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
$('#open-post')?.addEventListener('click', openAccount);
document.querySelector('[data-action="open-post"]')?.addEventListener('click', openAccount);
const profileView = $('#ys-ui-profile');
const settingsView = $('#ys-ui-settings');
const storeView = $('#store-main');
const storeHeader = $('#store-header');
const forumView = $('#forum');
const forumLink = document.querySelector('.top-nav a[href="#forum"]');
const profileLink = document.querySelector('.ys-ui-dock-link[href="#ys-ui-profile"]');
const settingsLink = document.querySelector('.ys-ui-dock-link[href="#ys-ui-settings"]');
const storeLink = document.querySelector('.ys-ui-dock-link[href="#mods"]');
function showCurrentView() {
  const isProfile = location.hash === '#ys-ui-profile';
  const isSettings = location.hash === '#ys-ui-settings';
  const isForum = location.hash === '#forum';
  const isStore = !isProfile && !isSettings && !isForum;
  if (profileView) profileView.hidden = !isProfile;
  if (settingsView) settingsView.hidden = !isSettings;
  if (forumView) forumView.hidden = !isForum;
  if (storeView) storeView.hidden = !isStore;
  if (storeHeader) storeHeader.hidden = isProfile || isSettings;
  for (const [link, active] of [[profileLink, isProfile], [settingsLink, isSettings], [storeLink, isStore]]) {
    if (active) link?.setAttribute('aria-current', 'page'); else link?.removeAttribute('aria-current');
  }
  if (isForum) forumLink?.setAttribute('aria-current', 'page'); else forumLink?.removeAttribute('aria-current');
  if (isProfile || isSettings) displayProfile(currentUser);
}
for (const [link, hash, view] of [[profileLink, '#ys-ui-profile', profileView], [settingsLink, '#ys-ui-settings', settingsView], [storeLink, '#mods', null]]) {
  link?.addEventListener('click', (event) => {
    event.preventDefault();
    if (location.hash !== hash) history.pushState(null, '', hash);
    showCurrentView();
    if (view) {
      window.scrollTo(0, 0);
      view.focus({ preventScroll:true });
    } else {
      document.querySelector(hash)?.scrollIntoView({ behavior:'smooth', block:'start' });
    }
  });
}
forumLink?.addEventListener('click', (event) => {
  event.preventDefault();
  if (location.hash !== '#forum') history.pushState(null, '', '#forum');
  showCurrentView();
  window.scrollTo(0, 0);
  forumView?.focus({ preventScroll:true });
});
const forumTabs = Array.from(document.querySelectorAll('[data-forum-tab]'));
const forumTabPanel = $('#forum-tabpanel');
const forumUnavailable = $('#forum-unavailable');
const forumTabNames = { photo:'Fotos', video:'Vídeos', mod:'Mods', port:'Ports' };
function selectForumTab(tab) {
  for (const candidate of forumTabs) {
    const selected = candidate === tab;
    candidate.setAttribute('aria-selected', String(selected));
    candidate.tabIndex = selected ? 0 : -1;
  }
  const name = forumTabNames[tab?.dataset.forumTab];
  if (name && forumTabPanel && forumUnavailable) {
    forumTabPanel.setAttribute('aria-labelledby', tab.id);
    forumUnavailable.textContent = `Feed de ${name} indisponível: a API atual não oferece um feed público. Nenhum conteúdo foi carregado ou inventado.`;
  }
}
for (const [index, tab] of forumTabs.entries()) {
  tab.addEventListener('click', () => selectForumTab(tab));
  tab.addEventListener('keydown', (event) => {
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const backward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (!forward && !backward && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? forumTabs.length - 1 : (index + (forward ? 1 : -1) + forumTabs.length) % forumTabs.length;
    forumTabs[next]?.focus();
    selectForumTab(forumTabs[next]);
  });
}
window.addEventListener('popstate', showCurrentView);
window.addEventListener('hashchange', showCurrentView);
showCurrentView();
$('#ys-ui-logout')?.addEventListener('click', () => $('#logout-button')?.click());
$('#close-account')?.addEventListener('click', () => accountDialog?.close?.());
accountDialog?.addEventListener('click', (event) => { if (event.target === accountDialog) accountDialog.close?.(); });
accountDialog?.addEventListener('close', () => {
  operationId++;
  const pending = pendingProfileUser;
  pendingProfileUser = null;
  if (pending && firebaseBundlePromise) void firebaseBundlePromise.then(({ auth, authSdk }) => authSdk.signOut(auth)).catch(() => {});
});

// Restore only the opaque backend cookie session; never persist Firebase tokens locally.
async function restoreSession() {
  const mine = operationId;
  try {
    const response = await fetchTimed(`${API}/api/auth/me`, { method:'GET', mode:'cors', credentials:'include', cache:'no-store', headers:{ accept:'application/json' } });
    if (!response.ok || mine !== operationId) return;
    const result = await response.json();
    if (!result.authenticated || !result.csrfToken || !result.user) { displayProfile(null); return; }
    csrfToken = result.csrfToken;
    currentUser = result.user;
    displayProfile(currentUser);
    $('#signed-in-user').textContent = typeof result.user.username === 'string' ? result.user.username : 'Conta conectada';
    if (accountDialog?.open) showScreen('signedIn');
  } catch { displayProfile(null); /* Login continues to work if session restoration is unavailable. */ }
}
displayProfile(null);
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
if (catalogList) initCatalogSearch({
  input:$('#catalog-search-input'),
  clearButton:$('#catalog-search-clear'),
  resultsElement:$('#catalog-search-status'),
  listElement:catalogList,
});
if (catalogList) void loadCatalog({ listElement:catalogList, countElement:$('#mod-count'), statusElement:$('#catalog-status') });
const profileList = $('#profile-list');
if (profileList) void loadProfiles({ listElement:profileList });

// Informational only: scheduling is not available in the current backend.
const deleteDialog = document.querySelector('#ys-ui-delete-dialog');
document.querySelector('#ys-ui-delete-open')?.addEventListener('click', () => {
  if (!deleteDialog) return;
  if (typeof deleteDialog.showModal === 'function') deleteDialog.showModal();
  else deleteDialog.setAttribute('open', '');
});
document.querySelector('#ys-ui-delete-close')?.addEventListener('click', () => {
  if (typeof deleteDialog?.close === 'function') deleteDialog.close();
  else deleteDialog?.removeAttribute('open');
});
