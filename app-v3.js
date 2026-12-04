import { loadCatalog, loadProfiles } from './catalog.js';

const $ = (selector) => document.querySelector(selector);

// The public catalog is read-only. Account and admin controls remain fail-closed.
const unavailable = 'Indisponível nesta cópia estática: autenticação e administração não estão habilitadas.';
const year = $('#year');
if (year) year.textContent = new Date().getFullYear();

for (const form of document.querySelectorAll('form')) {
  for (const control of form.querySelectorAll('input, textarea, select, button')) control.disabled = true;
  form.addEventListener('submit', (event) => event.preventDefault());
}
for (const selector of ['#register-message', '#user-login-message', '#complete-profile-message', '#login-message', '#mod-message']) {
  const message = $(selector);
  if (message) message.textContent = unavailable;
}

const adminLink = document.querySelector('a[href="#admin"]');
const adminDialog = $('#admin-dialog');
const loginMessage = $('#login-message');
adminLink?.addEventListener('click', (event) => {
  event.preventDefault();
  if (!adminDialog) return;
  if (!adminDialog.open) {
    if (typeof adminDialog.showModal === 'function') adminDialog.showModal();
    else adminDialog.setAttribute('open', '');
  }
  if (loginMessage) loginMessage.textContent = unavailable;
});
$('#close-admin')?.addEventListener('click', () => {
  if (adminDialog?.close) adminDialog.close();
  else adminDialog?.removeAttribute('open');
});
adminDialog?.addEventListener('click', (event) => {
  if (event.target === adminDialog) adminDialog.close?.();
});

const accountDialog = $('#account-dialog');
const accountTitle = $('#account-title');
const accountScreens = ['login', 'register', 'code'].map((name) => $(`#${name}-screen`));
function showAccountScreen(name) {
  const names = ['login', 'register', 'code'];
  accountScreens.forEach((screen, index) => { if (screen) screen.hidden = names[index] !== name; });
  if (accountTitle) accountTitle.textContent = name === 'login' ? 'Entrar' : name === 'register' ? 'Criar conta' : 'Verifique seu e-mail';
  const focusTarget = name === 'login' ? $('#open-register') : accountDialog?.querySelector(`[data-go="${name === 'register' ? 'login' : 'register'}"]`);
  focusTarget?.focus();
}
$('#open-post')?.addEventListener('click', () => {
  if (!accountDialog) return;
  showAccountScreen('login');
  if (!accountDialog.open) {
    if (typeof accountDialog.showModal === 'function') accountDialog.showModal();
    else accountDialog.setAttribute('open', '');
  }
  $('#open-register')?.focus();
});
$('#open-register')?.addEventListener('click', () => showAccountScreen('register'));
accountDialog?.querySelectorAll('[data-go]').forEach((button) => {
  button.addEventListener('click', () => showAccountScreen(button.dataset.go));
});
$('#close-account')?.addEventListener('click', () => {
  if (accountDialog?.close) accountDialog.close();
  else accountDialog?.removeAttribute('open');
});
accountDialog?.addEventListener('click', (event) => {
  if (event.target === accountDialog) accountDialog.close?.();
});

const catalogList = $('#mod-list');
if (catalogList) {
  void loadCatalog({ listElement: catalogList, countElement: $('#mod-count'), statusElement: $('#catalog-status') });
}
const profileList = $('#profile-list');
if (profileList) void loadProfiles({ listElement: profileList });
