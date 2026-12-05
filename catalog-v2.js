export const CATALOG_API = 'https://yajix-store-api-20261204.pages.dev/api/public/mods';
export const PROFILES_API = 'https://yajix-store-api-20261204.pages.dev/api/profiles';
const REQUEST_TIMEOUT_MS = 12000;
const MAX_RENDERED_MODS = 100;

function boundedText(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function mediaFireHref(value) {
  if (typeof value !== 'string' || value.length > 500) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
    if (!['mediafire.com', 'www.mediafire.com'].includes(url.hostname)) return null;
    if (!/^\/(?:file|view)\/[^/]+(?:\/|$)/.test(url.pathname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

function normalizeMod(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const name = boundedText(value.name, 120);
  if (!name) return null;
  return {
    name,
    description: boundedText(value.description, 2000),
    category: boundedText(value.category, 80),
    downloadUrl: mediaFireHref(value.mediafire_url),
  };
}

function textElement(document, tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function setCount(countElement, text) {
  if (countElement) countElement.textContent = text;
}

export function renderCatalog(mods, listElement, countElement, document = globalThis.document) {
  const validMods = Array.isArray(mods) ? mods.map(normalizeMod).filter(Boolean) : [];
  listElement.replaceChildren();
  listElement.setAttribute('aria-busy', 'false');

  if (!validMods.length) {
    listElement.append(textElement(document, 'p', 'empty-card', 'Ainda não há MODs publicados. Volte mais tarde.'));
    setCount(countElement, '0 MODS');
    return 0;
  }

  const visibleMods = validMods.slice(0, MAX_RENDERED_MODS);
  for (const mod of visibleMods) {
    const card = document.createElement('article');
    card.className = 'mod-card';
    card.append(textElement(document, 'h3', '', mod.name));
    if (mod.category) card.append(textElement(document, 'p', 'mod-category', mod.category));
    if (mod.description) card.append(textElement(document, 'p', '', mod.description));
    if (mod.downloadUrl) {
      const link = textElement(document, 'a', 'download-button', 'BAIXAR NO MEDIAFIRE ↗');
      link.href = mod.downloadUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', `Baixar ${mod.name} no MediaFire (abre em nova aba)`);
      card.append(link);
    } else {
      card.append(textElement(document, 'p', 'download-unavailable', 'Link de download inválido ou indisponível.'));
    }
    listElement.append(card);
  }

  const total = validMods.length;
  setCount(countElement, `${total} ${total === 1 ? 'MOD' : 'MODS'}${total > visibleMods.length ? ` · ${visibleMods.length} exibidos` : ''}`);
  return total;
}

function renderFailure(listElement, countElement, document, retry, message) {
  listElement.replaceChildren();
  listElement.setAttribute('aria-busy', 'false');
  const card = document.createElement('div');
  card.className = 'empty-card error-card';
  card.append(textElement(document, 'p', '', message));
  const button = textElement(document, 'button', 'retry-button', 'Tentar novamente');
  button.type = 'button';
  button.addEventListener('click', retry);
  card.append(button);
  listElement.append(card);
  setCount(countElement, 'INDISPONÍVEL');
}

async function fetchPublicJson(endpoint, fetchImpl) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(endpoint, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('public request failed');
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

export async function loadCatalog({
  listElement,
  countElement,
  statusElement,
  fetchImpl = globalThis.fetch,
  endpoint = CATALOG_API,
  document = globalThis.document,
}) {
  listElement.setAttribute('aria-busy', 'true');
  listElement.replaceChildren(textElement(document, 'p', 'loading-card', 'Carregando catálogo público…'));
  setCount(countElement, 'CARREGANDO');
  if (statusElement) statusElement.textContent = 'Carregando catálogo…';

  try {
    const payload = await fetchPublicJson(endpoint, fetchImpl);
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.mods)) throw new Error('invalid catalog response');
    const total = renderCatalog(payload.mods, listElement, countElement, document);
    if (statusElement) statusElement.textContent = total ? 'Catálogo público conectado' : 'Catálogo conectado · nenhum MOD publicado';
    return { ok: true, count: total };
  } catch {
    renderFailure(listElement, countElement, document, () => {
      void loadCatalog({ listElement, countElement, statusElement, fetchImpl, endpoint, document });
    }, 'Não foi possível carregar o catálogo. Verifique sua conexão e tente novamente.');
    if (statusElement) statusElement.textContent = 'Catálogo indisponível';
    return { ok: false, count: 0 };
  }
}

function normalizeProfile(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const username = boundedText(value.username, 24);
  if (!username) return null;
  const safeCount = (count) => {
    if ((typeof count !== 'number' && typeof count !== 'string') || String(count).trim() === '') return null;
    const parsed = Number(count);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  };
  return {
    username,
    followers: safeCount(value.followers),
    following: safeCount(value.following),
  };
}

export function renderProfiles(profiles, listElement, document = globalThis.document) {
  const validProfiles = Array.isArray(profiles) ? profiles.map(normalizeProfile).filter(Boolean) : [];
  listElement.replaceChildren();
  listElement.setAttribute('aria-busy', 'false');
  if (!validProfiles.length) {
    listElement.append(textElement(document, 'p', 'empty-card', 'Ainda não há perfis públicos.'));
    return 0;
  }
  for (const profile of validProfiles.slice(0, 200)) {
    const card = document.createElement('article');
    card.className = 'public-profile-card';
    card.append(textElement(document, 'h3', '', profile.username));
    const followers = profile.followers === null ? '—' : profile.followers.toLocaleString('pt-BR');
    const following = profile.following === null ? '—' : profile.following.toLocaleString('pt-BR');
    card.append(textElement(document, 'p', '', `${followers} seguidores · ${following} seguindo`));
    listElement.append(card);
  }
  return validProfiles.length;
}

export async function loadProfiles({
  listElement,
  statusElement,
  fetchImpl = globalThis.fetch,
  endpoint = PROFILES_API,
  document = globalThis.document,
}) {
  listElement.setAttribute('aria-busy', 'true');
  listElement.replaceChildren(textElement(document, 'p', 'loading-card', 'Carregando perfis públicos…'));
  try {
    const payload = await fetchPublicJson(endpoint, fetchImpl);
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.profiles)) throw new Error('invalid profiles response');
    const count = renderProfiles(payload.profiles, listElement, document);
    if (statusElement) statusElement.textContent = `${count} perfis públicos`;
    return { ok: true, count };
  } catch {
    renderFailure(listElement, null, document, () => {
      void loadProfiles({ listElement, statusElement, fetchImpl, endpoint, document });
    }, 'Não foi possível carregar os perfis. Tente novamente.');
    if (statusElement) statusElement.textContent = 'Perfis indisponíveis';
    return { ok: false, count: 0 };
  }
}
