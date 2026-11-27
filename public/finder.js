const form = document.querySelector('#finder-form');
const input = document.querySelector('#finder-q');
const status = document.querySelector('#finder-status');
const results = document.querySelector('#finder-results');
const more = document.querySelector('#finder-more');

const PAGE_SIZE = 50;
const search = { n: 0, q: '', offset: 0, total: 0, loaded: 0, busy: false };

function esc(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

function setStatus(text) {
  status.textContent = text;
}

function setMore(hasMore, remaining) {
  more.hidden = !hasMore;
  more.disabled = false;
  more.textContent = hasMore ? `加载更多（还剩 ${remaining} 联）` : '加载更多';
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    setStatus('已复制这一联。');
  } catch {
    setStatus('复制失败，可以手动选中。');
  }
}

function bindCopyButtons(nodes) {
  nodes.forEach(btn => {
    btn.addEventListener('click', () => copyText(`${btn.dataset.upper}\n${btn.dataset.lower}`));
  });
}

function renderMatches(matches, offset, append) {
  if (!append) results.innerHTML = '';
  const html = matches.map((m, i) => `
    <li>
      <button type="button" class="finder-result" data-upper="${esc(m.upper)}" data-lower="${esc(m.lower)}">
        <span class="no">${String(offset + i + 1).padStart(2, '0')}</span>
        <span class="poem"><span>${esc(m.upper)}</span><span>${esc(m.lower)}</span></span>
        <span class="copy">复制</span>
      </button>
    </li>`).join('');
  results.insertAdjacentHTML('beforeend', html);
  const fresh = [...results.querySelectorAll('.finder-result')].slice(-matches.length);
  bindCopyButtons(fresh);
}

async function loadMore() {
  if (search.busy || !search.n || !search.q) return;
  search.busy = true;
  more.disabled = true;
  more.textContent = '翻诗中…';
  try {
    const res = await fetch(`/api/find?n=${search.n}&q=${encodeURIComponent(search.q)}&offset=${search.offset}&limit=${PAGE_SIZE}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || '检索失败');
    if (!data.total) {
      search.total = 0;
      search.loaded = 0;
      results.innerHTML = '';
      setStatus('没有找到符合条件的联，换个字或位置试试。');
      setMore(false, 0);
      return;
    }
    search.total = data.total;
    search.loaded += data.matches.length;
    search.offset += data.matches.length;
    renderMatches(data.matches, search.offset - data.matches.length, search.offset > data.matches.length);
    const remaining = Math.max(0, search.total - search.loaded);
    setStatus(`找到 ${search.total} 联，已显示 ${search.loaded} 联。`);
    setMore(Boolean(data.hasMore), remaining);
  } catch (err) {
    setStatus(err.message || '检索失败，稍后再试。');
    setMore(search.total > search.loaded, Math.max(0, search.total - search.loaded));
  } finally {
    search.busy = false;
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const raw = input.value.trim();
  if (!raw) {
    setStatus('先写一句线索，例如 7，寒，0，绿，14。');
    input.focus();
    return;
  }
  const tokens = raw.split(/[,，\s]+/).filter(Boolean);
  const n = Number(tokens.shift());
  if (n !== 5 && n !== 7) {
    setStatus('第一个数只能是 5 或 7。');
    input.focus();
    return;
  }
  if (!tokens.length) {
    setStatus('至少写一个「字，位置」。');
    input.focus();
    return;
  }
  search.n = n;
  search.q = tokens.join(',');
  search.offset = 0;
  search.total = 0;
  search.loaded = 0;
  results.innerHTML = '';
  setMore(false, 0);
  setStatus('翻诗中…');
  await loadMore();
});

more.addEventListener('click', loadMore);

input.focus();
