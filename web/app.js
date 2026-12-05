// AI City — panel (czysty JavaScript, bez budowania; edytuj śmiało).
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (iso) => new Date(iso).toLocaleTimeString('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const fmtDate = (iso) => new Date(iso).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw', dateStyle: 'short', timeStyle: 'short' });
const zl = (n) => `${Number(n).toFixed(2)} zł`;
// kwoty w USD (budżet jest w USD) z przybliżeniem w złotówkach
const usd = (n, digits = 2) => `$${Number(n).toFixed(digits)} <span class="hint">≈ ${zl(n * usdPln)}</span>`;
const PRIO_PL = { wysoki: '▲ wysoki', normalny: 'normalny', niski: '▼ niski' };

const STATUS_PL = { queued: 'w kolejce', in_progress: 'w toku', waiting: 'czeka', done: 'zrobione', failed: 'nieudane',
  pending: 'czeka na Ciebie', approved: 'zatwierdzone', executed: 'wykonane', rejected: 'odrzucone', expired: 'wygasło',
  running: 'trwa', stopped: 'zatrzymana', budget: 'budżet', error: 'błąd' };
const tag = (s) => `<span class="tag ${esc(s)}">${esc(STATUS_PL[s] ?? s)}</span>`;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { ...(opts.body ? { 'content-type': 'application/json' } : {}), 'x-ai-city': '1', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) { showLogin(); throw new Error('Zaloguj się'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

let state = null;
let usdPln = 3.7;

// ───────── Stan i pasek górny ─────────
async function loadState() {
  state = await api('/api/state');
  usdPln = state.budget.usdPln;
  const b = state.budget;
  const pct = Math.min(100, (b.spentUsd / b.limitUsd) * 100);
  const cls = b.blocked ? 'bad' : b.spentUsd >= b.warnUsd ? 'warn' : 'ok';
  const ib = state.imageBudget;
  $('#status').innerHTML = [
    `<span class="pill ${state.mode === 'mock' ? 'warn' : 'ok'}">${state.mode === 'mock' ? 'TRYB DEMO' : 'Claude API'}</span>`,
    `<span class="pill ${cls}" title="≈ ${zl(b.spentUsd * usdPln)} / ${zl(b.limitUsd * usdPln)}">Dziś $${b.spentUsd.toFixed(2)} / $${b.limitUsd.toFixed(2)}${b.extraUsd ? ' (+' + b.extraUsd + ')' : ''}<span class="meter"><i style="width:${pct}%"></i></span></span>`,
    `<span class="pill ${ib.spentUsd >= ib.limitUsd ? 'bad' : 'ok'}">Obrazy $${ib.spentUsd.toFixed(2)} / $${ib.limitUsd}${state.imageMode === 'mock' ? ' · DEMO' : ''}</span>`,
    `<span class="pill ${state.telegram ? 'ok' : 'warn'}">Telegram: ${state.telegram ? 'połączony' : 'wyłączony'}</span>`,
    state.turnRunning ? `<span class="pill ok">⚙ Tura #${state.turnRunning} trwa…</span>` : '',
    state.stopped ? `<span class="pill bad">⛔ ZATRZYMANO</span>` : '',
  ].join('');
  // Przekroczony budżet: ta sama decyzja co przyciski na Telegramie
  const bb = $('#budget-banner');
  bb.hidden = !b.blocked;
  bb.innerHTML = b.blocked ? `💸 Budżet dzienny przekroczony: $${b.spentUsd.toFixed(2)} / $${b.limitUsd.toFixed(2)}. Zadania niekrytyczne wstrzymane.
    ${b.keep ? '<b>Zostawiono limit — agenci czekają do północy.</b>' : ''}
    <button class="btn ok" data-budget="raise">➕ Zwiększ limit (+$${b.stepUsd} na dziś)</button>
    ${b.keep ? '' : '<button class="btn" data-budget="keep">✋ Zostaw</button>'}` : '';
  $('#badge-approvals').textContent = state.pendingApprovals || '';
  const stop = $('#btn-stop');
  stop.textContent = state.stopped ? '▶ Wznów' : '⛔ STOP';
  stop.className = state.stopped ? 'btn ok' : 'btn danger';
  $('#btn-turn').disabled = state.stopped || !!state.turnRunning;
  renderTeam();
}

$('#budget-banner').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-budget]');
  if (!b) return;
  const r = await api(`/api/budget/${b.dataset.budget}`, { method: 'POST' });
  toast(r.message); loadState();
});

function renderTeam() {
  $('#team').innerHTML = (state?.agents ?? []).map((a) => `
    <div class="agent ${a.enabled ? '' : 'off'}" style="--c:${esc(a.color)}" data-agent="${esc(a.id)}">
      <div class="av">${esc(a.avatar)}</div><div class="nm">${esc(a.name)}</div>
      <div class="rl">${esc(a.role)} · ${esc(a.model)}</div></div>`).join('');
}

$('#team').addEventListener('click', async (e) => {
  const el = e.target.closest('[data-agent]');
  if (!el) return;
  const d = await api(`/api/agents/${el.dataset.agent}`);
  $('#agent-detail').innerHTML = `
    <h2>${esc(d.config.avatar)} ${esc(d.config.name)} — ${esc(d.config.role)}</h2>
    <p class="hint">Charakter: ${esc(d.config.personality)} · model ${esc(d.config.model)} · wysiłek ${esc(d.config.effort)} · maks. ${d.config.max_steps} kroków${d.config.enabled ? '' : ' · <b>WYŁĄCZONY</b>'}</p>
    ${d.config.profile.map((p) => `<p><b>${esc(p.label)}:</b> ${esc(p.text)}</p>`).join('')}
    ${d.config.reports.length ? `<p><b>Raporty na Telegram:</b> ${d.config.reports.map(esc).join(', ')}</p>` : ''}
    <p><b>Uprawnienia:</b> ${d.config.tools.map((t) => `<code>${esc(t)}</code>`).join(' ')}</p>
    <div class="grid2">
      <div><h2>Pamięć</h2><div class="list">${d.memory.map((m) => `<div class="item"><div class="meta">${fmtDate(m.ts)} · ${esc(m.kind)}${m.archived ? ' · zarchiwizowane' : ''}</div><pre>${esc(m.content)}</pre></div>`).join('') || '<p class="hint">Pusta.</p>'}</div></div>
      <div><h2>Ostatnie akcje</h2><div class="list">${d.actions.map((a) => `<div class="item"><div class="meta">${fmtDate(a.ts)} · ${esc(a.type)}${a.tool ? ' · ' + esc(a.tool) : ''}</div><pre>${esc(a.summary)}</pre></div>`).join('') || '<p class="hint">Brak.</p>'}</div></div>
    </div>`;
  $('#agent-dialog').showModal();
});

// ───────── Przyciski główne ─────────
$('#btn-turn').onclick = async () => { const r = await api('/api/turn', { method: 'POST' }); toast(r.message); loadState(); };
$('#btn-stop').onclick = async () => {
  if (state?.stopped) await api('/api/resume', { method: 'POST' });
  else if (confirm('Zatrzymać WSZYSTKICH agentów natychmiast?')) await api('/api/stop', { method: 'POST' });
  loadState();
};

// ───────── Polecenia i tury ─────────
$('#task-form').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('#task-text').value.trim();
  if (!text) return;
  await api('/api/tasks', { method: 'POST', body: { text, priority: $('#task-prio').value } });
  $('#task-text').value = '';
  if ($('#task-run').checked) { const r = await api('/api/turn', { method: 'POST' }); toast(r.message); }
  loadTasks(); loadState();
};

const agentLabel = (id) => { const a = state?.agents?.find((x) => x.id === id); return a ? `${a.avatar} ${a.name}` : id; };

async function loadTasks() {
  const tasks = await api('/api/tasks');
  const who = (t) => (t.created_by === 'wlasciciel' ? `👤 Ty (${esc(t.source)})` : `${esc(agentLabel(t.created_by))}`);
  $('#tasks').innerHTML = tasks.map((t) => `<div class="item prio-${esc(t.priority)}"><div class="meta">#${t.id} · ${fmtDate(t.created_at)} · ${who(t)} · <span class="prio">${esc(PRIO_PL[t.priority] ?? t.priority)}</span>${t.for_agent ? ' · dla: ' + esc(agentLabel(t.for_agent)) : ''} ${tag(t.status)}</div><pre>${esc(t.text)}</pre>${t.result ? `<div class="meta">↳ ${esc(t.result.slice(0, 300))}</div>` : ''}</div>`).join('') || '<p class="hint">Tablica jest pusta.</p>';
  const turns = await api('/api/turns');
  $('#turns').innerHTML = turns.map((t) => `<div class="item"><div class="meta">Tura #${t.id} · ${fmtDate(t.started_at)} · ${esc(t.trigger)} ${tag(t.status)} · kroki ${t.steps} · ${usd(t.cost_usd, 4)}</div><pre>${esc(t.summary ?? '')}</pre></div>`).join('') || '<p class="hint">Jeszcze nie było tur.</p>';
}

// ───────── Feed ─────────
const TYPE_PL = { turn_start: 'start tury', turn_end: 'koniec tury', llm_call: 'model', agent_text: 'wypowiedź', tool_call: 'narzędzie',
  tool_result: 'wynik', tool_blocked: 'BLOKADA', approval_requested: 'WNIOSEK', approval_decided: 'decyzja', approval_executed: 'wykonano',
  approval_failed: 'błąd wyk.', budget: 'BUDŻET', kill_switch: 'STOP', memory: 'pamięć', owner_command: 'polecenie', notify: 'powiadom.',
  config: 'konfiguracja', error: 'błąd', system: 'system', alarm: 'ALARM', report: 'raport', board_post: 'tablica' };
const evHtml = (a) => `<div class="ev ${esc(a.type)}"><span class="t">${fmtTime(a.ts)}</span><span class="ty">${esc(TYPE_PL[a.type] ?? a.type)}</span><span class="who">${esc(a.agent_id ?? '—')}${a.tool ? ' · ' + esc(a.tool) : ''}</span><span class="sm">${esc(a.summary)}${a.cost_usd ? ` <span class="hint">($${Number(a.cost_usd).toFixed(4)})</span>` : ''}</span></div>`;
async function loadFeed() { $('#feed').innerHTML = (await api('/api/feed?limit=200')).map(evHtml).join(''); }

// ───────── Zatwierdzenia ─────────
async function loadApprovals() {
  const rows = await api('/api/approvals');
  $('#approvals').innerHTML = rows.map((a) => `
    <div class="item"><div class="meta">#${a.id} · ${fmtDate(a.created_at)} · agent: ${esc(a.agent_id)} · ${esc(a.tool)} ${tag(a.status)}${a.decided_via ? ' · przez: ' + esc(a.decided_via) : ''}</div>
      <b>${esc(a.title)}</b><pre>${esc(a.summary)}</pre>
      ${a.result ? `<div class="meta">↳ ${esc(a.result)}</div>` : ''}
      ${a.status === 'pending' ? `<div class="row"><button class="btn ok" data-ap="${a.id}" data-d="approve">✅ Zatwierdź</button><button class="btn no" data-ap="${a.id}" data-d="reject">❌ Odrzuć</button></div>` : ''}
    </div>`).join('') || '<p class="hint">Pusto. Agenci jeszcze o nic nie prosili.</p>';
}
$('#approvals').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ap]');
  if (!b) return;
  b.disabled = true;
  try { const r = await api(`/api/approvals/${b.dataset.ap}/${b.dataset.d}`, { method: 'POST' }); toast(`Wniosek #${r.id}: ${STATUS_PL[r.status] ?? r.status}`); }
  catch (err) { toast(err.message); }
  loadApprovals(); loadState();
});

// ───────── Galeria ─────────
const PURPOSE_PL = { sketch: 'szkic', sales: 'sprzedażowa', text_heavy: 'z tekstem', chart: 'wykres' };
const imgUrl = (p) => `/api/files/raw?path=${encodeURIComponent(p)}`;
async function loadGallery() {
  const rows = await api('/api/images');
  const jobs = new Map();
  for (const r of rows) { if (!jobs.has(r.job_id)) jobs.set(r.job_id, []); jobs.get(r.job_id).push(r); }
  $('#gallery').innerHTML = [...jobs.values()].map((shots) => {
    shots.sort((a, b) => a.attempt - b.attempt);
    const f = shots[0];
    const cost = shots.reduce((s, x) => s + x.cost_usd, 0);
    return `<div class="job"><div class="job-head"><b>${esc(f.brief ?? '')}</b>
      <span class="tag">${esc(PURPOSE_PL[f.purpose] ?? f.purpose)}</span><span>${esc(f.provider)}/${esc(f.model)}</span>
      <span>${shots.length} ${shots.length === 1 ? 'próba' : 'próby'}</span><span>$${cost.toFixed(3)}</span><span>${esc(f.agent_id ?? '')} · ${fmtDate(f.ts)}</span>${f.mock ? '<span class="tag pending">DEMO</span>' : ''}</div>
      <div class="shots">${shots.map((x) => {
        const c = x.critique ? JSON.parse(x.critique) : null;
        const cls = x.score == null ? '' : x.score >= 8 ? 'ok' : x.score >= 6 ? 'mid' : 'bad';
        return `<div class="shot ${x.chosen ? 'chosen' : ''}"><img src="${imgUrl(x.path)}" alt="" loading="lazy" data-zoom="${esc(x.path)}">
          <div class="cap">${x.chosen ? '★ ' : ''}${f.purpose === 'chart' ? 'wykres' : `Próba ${x.attempt}`} ${x.score != null ? `· <span class="score ${cls}">${x.score}/10</span>` : ''}
          ${c ? `<div class="hint">${esc(c.verdict)}</div>` : ''}
          <details><summary>prompt i uwagi</summary><pre>${esc(x.prompt)}${c && c.defects?.length ? '\n\nWady: ' + esc(c.defects.join('; ')) : ''}\n\nPlik: ${esc(x.path)}</pre></details></div></div>`;
      }).join('')}</div></div>`;
  }).join('') || '<p class="hint">Jeszcze nie ma obrazów. Poproś Szefa np. o grafikę produktu albo wykres.</p>';
}
$('#gallery').addEventListener('click', (e) => {
  const img = e.target.closest('[data-zoom]');
  if (!img) return;
  const d = document.createElement('dialog');
  d.className = 'zoom';
  d.innerHTML = `<img src="${imgUrl(img.dataset.zoom)}" alt=""><form method="dialog"><button class="btn">Zamknij</button></form>`;
  document.body.appendChild(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
});

// ───────── Pliki ─────────
async function loadFiles() {
  const files = await api('/api/files');
  $('#files').innerHTML = files.map((f) => f.type === 'dir'
    ? `<div class="hint">📁 ${esc(f.path)}</div>`
    : `<div class="item" data-file="${esc(f.path)}">📄 ${esc(f.path)} <span class="hint">${f.size} B · ${fmtDate(f.modified)}</span></div>`).join('') || '<p class="hint">Workspace jest pusty.</p>';
}
$('#files').addEventListener('click', async (e) => {
  const el = e.target.closest('[data-file]');
  if (!el) return;
  $('#file-title').textContent = el.dataset.file;
  if (/\.(png|jpe?g|webp|svg)$/i.test(el.dataset.file)) {
    $('#file-content').innerHTML = `<img src="${imgUrl(el.dataset.file)}" alt="" style="max-width:100%">`;
    return;
  }
  const r = await api(`/api/files/content?path=${encodeURIComponent(el.dataset.file)}`);
  $('#file-content').textContent = r.text + (r.truncated ? '\n\n[…ucięto]' : '');
});

// ───────── Agenci: cały config/agents.yaml (zasady globalne + zespół) ─────────
async function loadAgentsEditor() {
  const t = await api('/api/team');
  const ed = $('#team-yaml');
  if (!ed.dataset.dirty) ed.value = t.yaml;
  $('#team-summary').innerHTML = t.agents.map((a) => `<div class="item" style="border-left:3px solid ${esc(a.color)}"><b>${esc(a.avatar)} ${esc(a.name)}</b> — ${esc(a.role)}${a.enabled ? '' : ' <span class="tag failed">wyłączony</span>'}
    <div class="meta">${esc(a.model)} · wysiłek ${esc(a.effort)} · ${a.max_steps} kroków · ${a.tools.map(esc).join(', ')}</div></div>`).join('');
  const l = t.rules.limity;
  $('#team-rules').innerHTML = `Budżet $${l.budzet_dzienny_usd}/dzień (ostrzeżenie ${l.budzet_ostrzezenie_procent}%) · maks. cena ${l.max_cena_produktu_pln} zł · marża min ${l.min_marza_procent}% / niska &lt;${l.niska_marza_ponizej_procent}% / cel ${l.docelowa_marza_procent}%`;
  const tools = await api('/api/tools');
  const RISK = { external: '<span class="tag pending">wymaga zatwierdzenia</span>', server: '<span class="tag waiting">serwer Anthropic</span>', internal: '<span class="tag done">wewnętrzne</span>' };
  $('#tools').innerHTML = tools.map((x) => `<div class="item"><b>${esc(x.name)}</b> ${RISK[x.risk] ?? ''}<div class="meta">${esc(x.description)}</div></div>`).join('');
}
$('#team-yaml').addEventListener('input', () => { $('#team-yaml').dataset.dirty = '1'; });
$('#team-reload').onclick = () => { delete $('#team-yaml').dataset.dirty; $('#team-msg').textContent = ''; loadAgentsEditor(); };
$('#team-save').onclick = async () => {
  try {
    const r = await api('/api/team', { method: 'PUT', body: { yaml: $('#team-yaml').value } });
    delete $('#team-yaml').dataset.dirty;
    $('#team-msg').textContent = `✔ Zapisano (${r.agents} agentów). Zmiany działają od następnego zadania; poprzednia wersja w data/agent-history/.`;
    loadState(); loadAgentsEditor();
  } catch (e) { $('#team-msg').textContent = '✖ ' + e.message; }
};

// ───────── Koszty ─────────
async function loadCosts() {
  const c = await api('/api/costs');
  const b = c.budget;
  $('#costs').innerHTML = `
    <p>Dziś (${esc(b.day)}): <b>${usd(b.spentUsd, 4)}</b> z limitu <b>$${b.limitUsd.toFixed(2)}</b>${b.extraUsd ? ` (w tym +$${b.extraUsd} zwiększenia na dziś)` : ''} · ostrzeżenie przy ${b.warnPercent}% ($${b.warnUsd.toFixed(2)}) · zostało $${b.remainingUsd.toFixed(2)} · kurs ${b.usdPln} zł/$</p>
    <p class="hint">Budżet obejmuje koszty API: Claude, obrazy, wideo, wyszukiwanie. Reklamy płatne liczone osobno.</p>
    <h2>Dziś wg agenta i modelu</h2>
    <table><tr><th>Agent</th><th>Model</th><th>Wywołania</th><th>Tokeny we</th><th>Cache odczyt</th><th>Tokeny wy</th><th>Wyszukiwania</th><th>Koszt</th></tr>
    ${c.byAgent.map((r) => `<tr><td>${esc(agentLabel(r.agent_id))}</td><td>${esc(r.model)}</td><td>${r.calls}</td><td>${r.input_tokens}</td><td>${r.cache_read_tokens}</td><td>${r.output_tokens}</td><td>${r.web_searches ?? 0}</td><td>${usd(r.cost_usd, 4)}</td></tr>`).join('')}</table>
    <h2>Obrazy dziś (osobny limit $${c.imageBudget.limitUsd}, wydano $${c.imageBudget.spentUsd.toFixed(3)})</h2>
    <table><tr><th>Dostawca</th><th>Model</th><th>Obrazy</th><th>Koszt (szacunek)</th></tr>
    ${c.images.map((r) => `<tr><td>${esc(r.provider)}</td><td>${esc(r.model)}${r.mock ? ' <span class="tag pending">DEMO</span>' : ''}</td><td>${r.count}</td><td>${usd(r.cost_usd, 3)}</td></tr>`).join('') || '<tr><td colspan="4" class="hint">brak</td></tr>'}</table>
    <h2>Ostatnie dni</h2>
    <table><tr><th>Dzień</th><th>Wywołania modelu</th><th>Tokeny</th><th>Wyszukiwania</th><th>Koszt Claude</th><th>Koszt obrazy</th><th>Razem</th></tr>
    ${c.byDay.map((r) => `<tr><td>${esc(r.day)}</td><td>${r.calls}</td><td>${r.tokens}</td><td>${r.web_searches ?? 0}</td><td>$${r.cost_usd.toFixed(4)}</td><td>$${r.image_cost_usd.toFixed(3)}</td><td>${usd(r.cost_usd + r.image_cost_usd)}</td></tr>`).join('')}</table>`;
}

// ───────── Zakładki, odświeżanie, SSE ─────────
const loaders = { command: loadTasks, feed: loadFeed, approvals: loadApprovals, gallery: loadGallery, files: loadFiles, agents: loadAgentsEditor, costs: loadCosts };
let current = 'command';
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-view]');
  if (!b) return;
  current = b.dataset.view;
  document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${current}`));
  loaders[current]?.();
});

let refreshTimer = null;
function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { loadState(); if (current !== 'agents' && current !== 'feed') loaders[current]?.(); }, 300);
}

function connectEvents() {
  const es = new EventSource('/api/events');
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === 'action') {
      const feed = $('#feed');
      feed.insertAdjacentHTML('afterbegin', evHtml(ev.action));
      while (feed.children.length > 300) feed.lastChild.remove();
    }
    if (ev.type !== 'hello') refreshSoon();
  };
  es.onerror = () => { es.close(); setTimeout(connectEvents, 3000); };
}

function toast(msg) {
  const t = document.createElement('div');
  t.textContent = msg;
  t.style.cssText = 'position:fixed;bottom:20px;right:20px;background:#141425;border:1px solid #2de2ff;padding:10px 16px;border-radius:10px;z-index:99;box-shadow:0 0 14px #2de2ff55';
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

function showLogin() { const d = $('#login-dialog'); if (!d.open) d.showModal(); }
$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  try { await api('/api/login', { method: 'POST', body: { password: $('#login-pass').value } }); $('#login-dialog').close(); boot(); }
  catch (err) { $('#login-msg').textContent = err.message; }
};

async function boot() {
  await loadState();
  await Promise.all([loadTasks(), loadFeed()]);
  connectEvents();
}
boot().catch(() => {});
