const form = document.querySelector('#finder-form');
const input = document.querySelector('#finder-q');
const status = document.querySelector('#finder-status');
const results = document.querySelector('#finder-results');

function esc(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

function setStatus(text) {
  status.textContent = text;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    setStatus('已复制这一联。');
  } catch {
    setStatus('复制失败，可以手动选中。');
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  results.innerHTML = '';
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
  setStatus('翻诗中…');
  try {
    const res = await fetch(`/api/find?n=${n}&q=${encodeURIComponent(tokens.join(','))}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || '检索失败');
    if (!data.total) {
      setStatus('没有找到符合条件的联，换个字或位置试试。');
      return;
    }
    setStatus(`找到 ${data.total} 联${data.total > data.shown ? `，先显示前 ${data.shown} 联` : ''}。`);
    results.innerHTML = data.matches.map((m, i) => `
      <li>
        <button type="button" class="finder-result" data-upper="${esc(m.upper)}" data-lower="${esc(m.lower)}">
          <span class="no">${String(i + 1).padStart(2, '0')}</span>
          <span class="poem"><span>${esc(m.upper)}</span><span>${esc(m.lower)}</span></span>
          <span class="copy">复制</span>
        </button>
      </li>`).join('');
    results.querySelectorAll('.finder-result').forEach(btn => {
      btn.addEventListener('click', () => copyText(`${btn.dataset.upper}\n${btn.dataset.lower}`));
    });
  } catch (err) {
    setStatus(err.message || '检索失败，稍后再试。');
  }
});

input.focus();
