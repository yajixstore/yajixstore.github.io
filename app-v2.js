const $ = (selector) => document.querySelector(selector);

// GitHub Pages serves static files only. This build intentionally has no API
// client, Firebase calls, local-storage persistence, or fabricated responses.
const unavailable = 'Indisponível nesta cópia estática: conecte o backend seguro para usar este recurso.';

const year = $('#year');
if (year) year.textContent = new Date().getFullYear();
const count = $('#mod-count');
if (count) count.textContent = 'OFFLINE';

for (const form of document.querySelectorAll('form')) {
  for (const control of form.querySelectorAll('input, textarea, select, button')) control.disabled = true;
}
for (const selector of ['#register-message', '#user-login-message', '#complete-profile-message', '#login-message', '#mod-message']) {
  const message = $(selector);
  if (message) message.textContent = unavailable;
}

const adminLink = document.querySelector('a[href="#admin"]');
const dialog = $('#admin-dialog');
const loginMessage = $('#login-message');
adminLink?.addEventListener('click', (event) => {
  event.preventDefault();
  if (!dialog) return;
  if (!dialog.open) {
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }
  if (loginMessage) loginMessage.textContent = unavailable;
});
$('#close-admin')?.addEventListener('click', () => {
  if (dialog?.close) dialog.close();
  else dialog?.removeAttribute('open');
});
dialog?.addEventListener('click', (event) => {
  if (event.target === dialog) dialog.close?.();
});
