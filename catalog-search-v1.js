function normalizeSearchText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .trim();
}

export function filterCatalogCards(cards, query) {
  const needle = normalizeSearchText(query);
  let visible = 0;
  for (const card of cards) {
    const matches = !needle || normalizeSearchText(card.searchText).includes(needle);
    card.hidden = !matches;
    if (matches) visible += 1;
  }
  return { visible, total: cards.length };
}

function cardSearchText(card) {
  return [...card.querySelectorAll('h3, .mod-category, p:not(.download-unavailable)')]
    .map((element) => element.textContent || '')
    .join(' ');
}

export function initCatalogSearch({ input, clearButton, resultsElement, listElement }) {
  if (!input || !clearButton || !resultsElement || !listElement) return;

  function update() {
    const cards = [...listElement.querySelectorAll('.mod-card')].map((element) => ({
      searchText: cardSearchText(element),
      get hidden() { return element.hidden; },
      set hidden(value) { element.hidden = value; },
    }));
    const ready = listElement.getAttribute('aria-busy') !== 'true' && cards.length > 0;
    input.disabled = !ready;
    clearButton.disabled = !ready || !input.value;

    if (!ready) {
      resultsElement.hidden = true;
      resultsElement.textContent = '';
      return;
    }

    const query = input.value.trim();
    const result = filterCatalogCards(cards, query);
    if (!query) {
      resultsElement.hidden = true;
      resultsElement.textContent = '';
      return;
    }
    resultsElement.hidden = false;
    if (result.visible === 0) {
      resultsElement.textContent = 'Nenhum MOD corresponde à busca. Ajuste os termos ou limpe a busca.';
    } else {
      const noun = result.visible === 1 ? 'MOD encontrado' : 'MODs encontrados';
      resultsElement.textContent = `${result.visible} ${noun} entre ${result.total} carregados.`;
    }
  }

  input.addEventListener('input', update);
  clearButton.addEventListener('click', () => {
    input.value = '';
    update();
    input.focus();
  });

  const observer = new MutationObserver(update);
  observer.observe(listElement, { attributes: true, attributeFilter: ['aria-busy'], childList: true, subtree: true });
  update();
}
