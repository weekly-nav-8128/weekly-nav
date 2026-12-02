/* 科技爱好者周刊 · 全量导航 — application logic */
let DATA = null;
let TRANS = null;
let state = { tab: 'nav', query: '', year: '', section: '', tag: '', sortNewest: true, limit: 40, favorites: new Set() };

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* ---- 访问控制：服务端 MySQL 保存 MD5 密码并核对 ---- */
let appStarted = false;
function showGate(message) {
  $('gate').style.display = 'flex';
  $('gateError').textContent = message || '';
  $('gateInput').value = '';
  setTimeout(() => $('gateInput').focus(), 0);
}
function shakeGate() {
  const card = document.querySelector('.gate-card');
  card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
}
async function tryUnlock() {
  const v = $('gateInput').value.trim();
  if (!v) { $('gateError').textContent = '请输入访问密码'; return false; }
  const btn = $('gateBtn');
  if (btn) btn.disabled = true;
  $('gateError').textContent = '正在验证…';
  try {
    const r = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: v })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) {
      $('gateError').textContent = d.error || '验证失败，请重试';
      shakeGate();
      $('gateInput').select();
      return false;
    }
    $('gate').style.display = 'none';
    startAppCore();
    return true;
  } catch (err) {
    $('gateError').textContent = '无法连接后端服务：' + err.message;
    shakeGate();
    return false;
  } finally {
    if (btn) btn.disabled = false;
  }
}
async function lockSite() {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch (_) {}
  appStarted = false;
  closeModal();
  closeIssue();
  showGate('');
}
async function startApp() {
  try {
    const r = await fetch('/api/auth/status', { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (d.authenticated) startAppCore();
    else showGate('');
  } catch (err) {
    showGate('后端服务未就绪，请稍后重试');
  }
}
async function startAppCore() {
  if (appStarted) return;
  appStarted = true;
  await init();
}

async function init() {
  try {
    const [d, t] = await Promise.all([
      fetch('data.json', { credentials: 'same-origin' }).then(r => {
        if (r.status === 401) throw new Error('登录状态已失效，请重新验证');
        return r.json();
      }),
      fetch('translations.json', { credentials: 'same-origin' }).then(r => r.json()).catch(() => ({items:{}}))
    ]);
    DATA = d;
    TRANS = t;
    state.favorites = new Set(JSON.parse(localStorage.getItem('weekly-favs') || '[]'));
    buildFilters();
    renderStats();
    updateFavCount();
    render();
    // /
    document.addEventListener('keydown', e => {
      if (e.key === '/' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); $('searchInput').focus(); }
      if (e.key === 'Escape') { closeModal(); closeIssue(); }
    });
    $('searchInput').addEventListener('input', e => { state.query = e.target.value.trim(); state.limit = 40; render(); });
    if (localStorage.getItem('weekly-theme') === 'dark') document.documentElement.setAttribute('data-theme','dark');
  } catch (err) {
    $('cards').innerHTML = '<p style="color:var(--accent);padding:40px">数据加载失败：' + esc(err.message) + '</p>';
  }
}

function entries() {
  return DATA.e.map(a => ({
    id:a[0], issue:a[1], section:a[2], title:a[3], desc:a[4], url:a[5],
    domain:a[6], lang:a[7], tags:a[8], image:a[9], year:a[10], date:a[11]
  }));
}

function buildFilters() {
  const years = [...new Set(DATA.e.map(e => e[10]))].sort((a,b)=>b-a);
  $('yearFilter').innerHTML = '<option value="">全部年份</option>' + years.map(y=>`<option value="${y}">${y}</option>`).join('');
  const secs = [...new Set(DATA.e.map(e => e[2]))].sort((a,b)=>DATA.stats.sections.findIndex(x=>x[0]===a)-DATA.stats.sections.findIndex(x=>x[0]===b));
  $('sectionFilter').innerHTML = '<option value="">全部栏目</option>' + secs.map(s=>`<option value="${esc(s)}">${esc(s)}</option>`).join('');
  const tags = DATA.stats.tags.filter(t=>t[0]!=='其他').slice(0,8);
  $('tagRow').innerHTML = `<button class="tag-chip ${state.tag===''?'active':''}" onclick="setTag('')">全部 <span class="cnt">${DATA.e.length.toLocaleString()}</span></button>` +
    tags.map(([t,c])=>`<button class="tag-chip ${state.tag===t?'active':''}" onclick="setTag('${esc(t)}')">${esc(t)} <span class="cnt">${c.toLocaleString()}</span></button>`).join('') +
    `<button class="tag-chip" id="moreTags" onclick="toggleTags()">展开 ▾</button>`;
}

function renderStats() {
  const m = DATA.m;
  const items = [
    [m.issues, '期数'], [m.entries.toLocaleString(), '导航条目'], [m.links.toLocaleString(), '链接总数'],
    [m.uniqueLinks.toLocaleString(), '唯一链接'], [m.tools.toLocaleString(), '工具条目'],
    [(m.words/10000).toFixed(0), '万字正文']
  ];
  $('statsGrid').innerHTML = items.map(([n,l])=>`<div class="stat-item"><div class="stat-num">${n}</div><div class="stat-label">${l}</div></div>`).join('');
}

function setTag(t) { state.tag = state.tag===t?'':t; render(); }
function toggleTags() {
  const row = $('tagRow');
  const all = DATA.stats.tags.filter(t=>t[0]!=='其他');
  if (row.dataset.expanded) {
    row.innerHTML = `<button class="tag-chip ${state.tag===''?'active':''}" onclick="setTag('')">全部 <span class="cnt">${DATA.e.length.toLocaleString()}</span></button>` +
      all.slice(0,8).map(([t,c])=>`<button class="tag-chip ${state.tag===t?'active':''}" onclick="setTag('${esc(t)}')">${esc(t)} <span class="cnt">${c.toLocaleString()}</span></button>`).join('') +
      `<button class="tag-chip" onclick="toggleTags()">展开 ▾</button>`;
    delete row.dataset.expanded;
  } else {
    row.innerHTML = `<button class="tag-chip ${state.tag===''?'active':''}" onclick="setTag('')">全部 <span class="cnt">${DATA.e.length.toLocaleString()}</span></button>` +
      all.map(([t,c])=>`<button class="tag-chip ${state.tag===t?'active':''}" onclick="setTag('${esc(t)}')">${esc(t)} <span class="cnt">${c.toLocaleString()}</span></button>`).join('') +
      `<button class="tag-chip" onclick="toggleTags()">收起 ▴</button>`;
    row.dataset.expanded = '1';
  }
}
function toggleSort() {
  state.sortNewest = !state.sortNewest;
  $('sortBtn').textContent = state.sortNewest ? '最新优先 ↓' : '最早优先 ↑';
  render();
}

function filtered() {
  const q = state.query.toLowerCase();
  let list = entries().filter(e => {
    if (state.tab==='article' && e.section!=='文章') return false;
    if (state.tab==='tool' && e.section!=='工具') return false;
    if (state.tab==='quote' && e.section!=='金句') return false;
    if (state.year && String(e.year)!==state.year) return false;
    if (state.section && e.section!==state.section) return false;
    if (state.tag && !e.tags.includes(state.tag)) return false;
    if (q) {
      const hay = `${e.title} ${e.desc} ${e.tags.join(' ')} #${e.issue} ${e.domain}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  list.sort((a,b)=> state.sortNewest ? b.issue-a.issue : a.issue-b.issue);
  return list;
}

function highlight(text, q) {
  if (!q) return esc(text);
  const i = text.toLowerCase().indexOf(q);
  if (i<0) return esc(text);
  return esc(text.slice(0,i)) + '<mark>' + esc(text.slice(i,i+q.length)) + '</mark>' + esc(text.slice(i+q.length));
}

function render() {
  if (state.tab==='issues') { renderIssues(); return; }
  if (state.tab==='stats') { renderCharts(); return; }
  $('navControls').style.display = '';
  $('cards').style.display = '';
  $('issuesView').style.display = 'none';
  $('statsView').style.display = 'none';
  const list = filtered();
  const shown = list.slice(0, state.limit);
  const q = state.query.toLowerCase();
  $('resultInfo').textContent = `共 ${list.length.toLocaleString()} 条 · 已显示 ${shown.length.toLocaleString()} 条`;
  $('cards').innerHTML = shown.map(e => `
    <div class="card" onclick="openDetail('${e.id}')">
      <div class="card-head">
        <span class="issue-tag">#${e.issue}</span>
        <span class="sec-tag">${esc(e.section)}</span>
        <span class="dot">·</span><span>${esc(e.domain||'—')}</span>
        ${e.lang!=='中文'?`<span class="mini-tag lang-tag">${esc(e.lang)}原文</span>`:''}
      </div>
      <div class="card-title">${highlight(e.title, q)}</div>
      <div class="card-desc">${highlight(e.desc, q)}</div>
      <div class="card-tags">${e.tags.map(t=>`<span class="mini-tag">${esc(t)}</span>`).join('')}</div>
      <span class="fav-star ${state.favorites.has(e.id)?'on':''}" onclick="event.stopPropagation();toggleFav('${e.id}')" title="收藏">
        <svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
      </span>
    </div>`).join('') || '<p style="color:var(--text-3);padding:40px;grid-column:1/-1">没有匹配的条目，试试其他关键词。</p>';
  $('loadMoreWrap').style.display = shown.length < list.length ? '' : 'none';
}

function loadMore() { state.limit += 40; render(); }

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tab').forEach(t=>t.classList.toggle('active', t.dataset.tab===tab));
  if (tab==='nav'||tab==='article'||tab==='tool'||tab==='quote') {
    $('navControls').style.display='';
    $('cards').style.display='';
    $('issuesView').style.display='none';
    $('statsView').style.display='none';
    $('yearFilter').value=''; $('sectionFilter').value=''; state.year=''; state.section=''; state.tag='';
    state.limit=40; render();
  } else if (tab==='issues') { renderIssues(); }
  else if (tab==='stats') { renderCharts(); }
  window.scrollTo({top:0, behavior:'smooth'});
}

function renderIssues() {
  $('navControls').style.display='none'; $('cards').style.display='none';
  $('loadMoreWrap').style.display='none';
  $('issuesView').style.display='';
  $('statsView').style.display='none';
  const byYear = {};
  DATA.i.forEach(([num,title,year,month])=>{ (byYear[year]=byYear[year]||[]).push([num,title,month]); });
  $('issuesView').innerHTML = Object.keys(byYear).sort((a,b)=>b-a).map(y=>`
    <div class="year-block">
      <div class="year-title">${y} <span style="font-size:12px;color:var(--text-3);font-weight:400">（${byYear[y].length} 期）</span></div>
      <div class="issue-grid">${byYear[y].map(([n,t,m])=>`
        <div class="issue-item" onclick="jumpToIssue(${n})">
          <div class="num">第 ${n} 期 · ${m} 月 <button class="issue-read" onclick="event.stopPropagation();viewIssue(${n})">阅读本期全文 ↗</button></div><div class="ttl">${esc(t)}</div>
        </div>`).join('')}</div>
    </div>`).join('');
}

function jumpToIssue(n) {
  switchTab('nav');
  state.query = '#'+n;
  $('searchInput').value = '';
  state.query = '';
  // filter by issue number directly
  const list = entries().filter(e=>e.issue===n);
  $('cards').innerHTML = list.map(e=>cardHtml(e,'')).join('');
  $('resultInfo').textContent = `第 ${n} 期 · 共 ${list.length} 条`;
  $('loadMoreWrap').style.display='none';
  window.scrollTo({top:0, behavior:'smooth'});
}

function cardHtml(e, q) { return `<div class="card" onclick="openDetail('${e.id}')">
  <div class="card-head"><span class="issue-tag">#${e.issue}</span><span class="sec-tag">${esc(e.section)}</span><span class="dot">·</span><span>${esc(e.domain||'—')}</span>
  ${e.lang!=='中文'?`<span class="mini-tag lang-tag">${esc(e.lang)}原文</span>`:''}</div>
  <div class="card-title">${highlight(e.title,q)}</div><div class="card-desc">${highlight(e.desc,q)}</div>
  <div class="card-tags">${e.tags.map(t=>`<span class="mini-tag">${esc(t)}</span>`).join('')}</div></div>`; }

function renderCharts() {
  $('navControls').style.display='none'; $('cards').style.display='none';
  $('loadMoreWrap').style.display='none';
  $('issuesView').style.display='none';
  $('statsView').style.display='';
  const maxSec = Math.max(...DATA.stats.sections.map(x=>x[1]));
  const maxTag = Math.max(...DATA.stats.tags.filter(t=>t[0]!=='其他').map(x=>x[1]));
  const maxYear = Math.max(...DATA.stats.years.map(x=>x[1]));
  $('statsView').innerHTML = `
    <div class="chart-card"><h3>栏目分布</h3>${DATA.stats.sections.map(([n,c])=>`
      <div class="bar-row"><span class="bar-label">${esc(n)}</span><div class="bar-track"><div class="bar-fill" style="width:${c/maxSec*100}%"></div></div><span class="bar-val">${c.toLocaleString()}</span></div>`).join('')}</div>
    <div class="chart-card"><h3>标签分布（TOP 14）</h3>${DATA.stats.tags.filter(t=>t[0]!=='其他').slice(0,14).map(([n,c])=>`
      <div class="bar-row"><span class="bar-label">${esc(n)}</span><div class="bar-track"><div class="bar-fill" style="width:${c/maxTag*100}%;background:#7a8b99"></div></div><span class="bar-val">${c.toLocaleString()}</span></div>`).join('')}</div>
    <div class="chart-card"><h3>每年条目数</h3><div class="year-chart">${DATA.stats.years.map(([y,c])=>`
      <div class="year-col"><div class="year-bar" style="height:${c/maxYear*130}px"></div><span class="year-lbl">${y}</span></div>`).join('')}</div></div>`;
}

function openDetail(id) {
  const e = entries().find(x=>x.id===id);
  if (!e) return;
  const tr = (TRANS.items||{})[id];
  const isForeign = e.lang!=='中文';
  const hasFull = !!(tr && tr.fullTranslation && tr.fullTranslation.length);
  let transHtml = '';
  if (tr) {
    transHtml = `<div class="trans-box"><h4>📖 中文译文 / 网页快照</h4>
      ${tr.originalTitle?`<p style="color:var(--text-3);font-size:12px">原文标题：${esc(tr.originalTitle)}${tr.originalDate?' · '+esc(tr.originalDate):''}</p>`:''}
      ${tr.translation.map(p=>`<p>${esc(p)}</p>`).join('')}
      ${tr.originalExcerpt?`<div class="original-box"><h4>English Original</h4>${tr.originalExcerpt.map(p=>`<p>${esc(p)}</p>`).join('')}</div>`:''}
      <p style="color:var(--text-3);font-size:11.5px;margin-top:10px">${esc(tr.snapshot||'')}</p></div>`;
  } else if (isForeign) {
    transHtml = `<div class="trans-box"><h4>📖 中文译文（周刊作者提供）</h4><p>${esc(e.desc)}</p>
      <p style="color:var(--text-3);font-size:11.5px;margin-top:8px">原文为${esc(e.lang)}，上面是周刊的中文译文。若原站无法访问，此译文即为内容快照。</p></div>`;
  }
  $('modalContent').innerHTML = `
    <div class="modal-meta"><span class="issue-tag">#${e.issue}</span><span>${esc(e.section)}</span><span>·</span><span>${esc(e.domain||'')}</span><span>·</span><span>${esc(e.date)}</span>
    ${isForeign?`<span class="mini-tag lang-tag">${esc(e.lang)}原文</span>`:''}</div>
    <h2>${esc(e.title)}</h2>
    <div class="modal-desc">${esc(e.desc)}</div>
    ${e.image?`<img class="modal-img" src="${esc(e.image)}" loading="lazy" onerror="this.style.display='none'">`:''}
    ${transHtml}
    <div class="fulltext-box" id="fulltextBox" style="display:none"></div>
    <div class="modal-tags">${e.tags.map(t=>`<span class="mini-tag">${esc(t)}</span>`).join('')}</div>
    <div class="modal-actions">
      ${hasFull?`<button class="btn accent" onclick="toggleFullText('${e.id}')">📄 全文中文译文</button>`:''}
      ${isForeign&&e.url?`<button class="btn" onclick="liveFullText('${e.id}')" title="服务端代理抓取原文并翻译，译文缓存入库">🌐 全文翻译</button>`:''}
      ${e.url?`<a class="btn primary" href="${esc(e.url)}" target="_blank" rel="noopener">访问原文 ↗</a>`:''}
      <button class="btn" onclick="toggleFav('${e.id}')">${state.favorites.has(e.id)?'★ 已收藏':'☆ 收藏'}</button>
      <button class="btn" onclick="viewIssue(${e.issue})">查看第 ${e.issue} 期</button>
    </div>`;
  $('modal').classList.add('show');
}
function renderFullText(id) {
  const tr = (TRANS.items||{})[id];
  if (!tr || !tr.fullTranslation) return '';
  const cn = tr.fullTranslation.map(p=>`<p>${esc(p)}</p>`).join('');
  const en = (tr.fullOriginal||[]).map(p=>`<p>${esc(p)}</p>`).join('');
  const bi = tr.fullTranslation.map((p,i)=>`<div class="bi-row"><div>${esc(p)}</div><div class="bi-en">${esc((tr.fullOriginal||[])[i]||'')}</div></div>`).join('');
  return `<div class="fulltext-head"><h4>📄 ${esc(tr.fullTitle||'全文译文')}</h4><div class="fulltext-tabs">
      <button class="ft-tab active" data-view="cn" onclick="setFullView('cn')">中文全文</button>
      <button class="ft-tab" data-view="en" onclick="setFullView('en')">英文原文</button>
      <button class="ft-tab" data-view="bi" onclick="setFullView('bi')">中英对照</button>
    </div></div>
    <div class="ft-view" id="ft-cn">${cn}</div>
    <div class="ft-view en" id="ft-en" style="display:none">${en||'<p>暂无英文原文</p>'}</div>
    <div class="ft-view" id="ft-bi" style="display:none">${bi}</div>
    <p class="ft-note">${esc(tr.fullNote||'')}</p>`;
}
function toggleFullText(id) {
  const box = $('fulltextBox');
  if (!box) return;
  if (!box.innerHTML) box.innerHTML = renderFullText(id);
  const opening = box.style.display === 'none';
  box.style.display = opening ? '' : 'none';
  if (opening) box.scrollIntoView({ behavior:'smooth', block:'nearest' });
}
function setFullView(v) {
  ['cn','en','bi'].forEach(x => { const el = $('ft-'+x); if (el) el.style.display = (x===v?'':'none'); });
  document.querySelectorAll('.ft-tab').forEach(b => b.classList.toggle('active', b.dataset.view===v));
}
function openCuratedFull() {
  if (!DATA) return;
  const e = entries().find(x => { const t = (TRANS.items||{})[x.id]; return t && t.fullTranslation && t.fullTranslation.length; });
  if (!e) { toast('暂无内置全文译文'); return; }
  closeModal(); openDetail(e.id);
  const box = $('fulltextBox');
  if (box) { if (!box.innerHTML) box.innerHTML = renderFullText(e.id); box.style.display = ''; }
}

/* ---- 通用全文翻译：服务端抓取原文 + 服务端翻译代理 + MySQL 缓存 ---- */
let liveTransState = { id:null, original:[], chinese:[], running:false, cancel:false };

function renderLiveFull(id) {
  const s = liveTransState;
  const cn = s.chinese.map(p => `<p>${esc(p)}</p>`).join('');
  const en = s.original.map(p => `<p>${esc(p)}</p>`).join('');
  const bi = s.chinese.map((p, i) => `<div class="bi-row"><div>${esc(p)}</div><div class="bi-en">${esc(s.original[i] || '')}</div></div>`).join('');
  const done = s.chinese.filter(x => x && !x.startsWith('［翻译失败')).length, total = s.original.length || s.chinese.length;
  const progress = s.running ? `<div class="ft-progress">正在翻译 ${done}/${total} 段… <span class="ft-spin"></span></div>` : '';
  const err = s.error ? `<p class="ft-note" style="color:var(--accent)">${esc(s.error)}</p>` : '';
  const src = s.source ? `<p class="ft-note" style="color:var(--text-3);font-size:11px">原文来源：${esc(s.source)}</p>` : '';
  return `<div class="fulltext-head"><h4>🌐 全文中文翻译${s.cached?' <span style="font-size:10px;color:var(--text-3);font-weight:400">（服务端缓存）</span>':''}</h4><div class="fulltext-tabs">
      <button class="ft-tab active" data-view="cn" onclick="setFullView('cn')">中文译文</button>
      <button class="ft-tab" data-view="en" onclick="setFullView('en')">原文</button>
      <button class="ft-tab" data-view="bi" onclick="setFullView('bi')">中英对照</button>
    </div></div>${progress}${err}${src}
    <div class="ft-view" id="ft-cn">${cn || '<p style="color:var(--text-3)">翻译中…</p>'}</div>
    <div class="ft-view en" id="ft-en" style="display:none">${en}</div>
    <div class="ft-view" id="ft-bi" style="display:none">${bi}</div>
    <p class="ft-note">原文由服务端代理获取，译文由服务端翻译代理生成并写入 MySQL 缓存，仅供参考。</p>`;
}

function refreshLiveFull(id) {
  const box = $('fulltextBox');
  if (!box) return;
  const active = document.querySelector('.ft-tab.active');
  const view = active && active.dataset.view ? active.dataset.view : 'cn';
  box.innerHTML = renderLiveFull(id);
  if (view !== 'cn') setFullView(view);
}

async function liveFullText(id) {
  const e = entries().find(x => x.id === id);
  if (!e) return;
  const tr = (TRANS.items || {})[id];
  // 有内置全文译文，直接走静态三视图
  if (tr && tr.fullTranslation && tr.fullTranslation.length) {
    const box = $('fulltextBox');
    if (box) { box.innerHTML = renderFullText(id); box.style.display = ''; }
    return;
  }
  const box = $('fulltextBox');
  if (!box) return;
  box.style.display = '';
  liveTransState = { id, original:[], chinese:[], running:true, cancel:false, error:null, cached:false, source:'' };
  box.innerHTML = renderLiveFull(id);

  // 1) 服务端代理获取原文；本地快照、MySQL 缓存、在线抓取均由后端决定
  let article;
  try {
    const r = await fetch('/api/article?id=' + encodeURIComponent(id), { credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    article = d;
  } catch (err) {
    liveTransState.running = false;
    liveTransState.error = '原文获取失败：' + err.message;
    refreshLiveFull(id);
    return;
  }

  const parts = Array.isArray(article.original) ? article.original : [];
  if (!parts.length) {
    liveTransState.running = false;
    liveTransState.error = '暂未提取到可翻译的正文。';
    refreshLiveFull(id);
    return;
  }
  liveTransState.original = parts;
  liveTransState.chinese = new Array(parts.length).fill('');
  liveTransState.source = article.source || '';
  refreshLiveFull(id);

  let okCount = 0;
  let allCached = true;
  for (let i = 0; i < parts.length; i++) {
    if (liveTransState.cancel) break;
    try {
      const r = await fetch('/api/translate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, text: parts[i], lang: e.lang || article.lang })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
      liveTransState.chinese[i] = d.text || '［翻译结果为空］';
      okCount++;
      if (!d.cached) allCached = false;
    } catch (err) {
      liveTransState.chinese[i] = '［翻译失败：' + err.message + '，可查看原文］';
    }
    if (i % 2 === 0 || i === parts.length - 1) refreshLiveFull(id);
    if (i < parts.length - 1) await new Promise(r => setTimeout(r, 60));
  }
  liveTransState.running = false;
  liveTransState.cached = allCached;
  if (okCount === 0) liveTransState.error = '翻译服务暂时不可用，请稍后重试。';
  refreshLiveFull(id);
}
function inlineMd(s) {
  return esc(s)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}
function mdToHtml(md) {
  const out = [];
  md.split('\n').forEach(raw => {
    const l = raw.trim();
    if (!l) return;
    const img = l.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (img) { out.push(`<img src="${esc(img[2])}" alt="${esc(img[1])}" loading="lazy">`); return; }
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) { const n = Math.min(h[1].length, 3); out.push(`<h${n}>${inlineMd(h[2])}</h${n}>`); return; }
    const li = l.match(/^(?:\d+[.、]|[-*])\s+(.*)$/);
    if (li) { out.push(`<li>${inlineMd(li[1])}</li>`); return; }
    if (/^>\s?/.test(l)) { out.push(`<blockquote>${inlineMd(l.replace(/^>\s?/,''))}</blockquote>`); return; }
    out.push(`<p>${inlineMd(l)}</p>`);
  });
  return out.join('');
}
async function viewIssue(n) {
  const ov = $('issueOverlay');
  ov.classList.add('show');
  $('issueContent').innerHTML = `<p class="issue-meta">正在加载第 ${n} 期…</p>`;
  try {
    const r = await fetch('issues/issue-' + n + '.md', { credentials: 'same-origin' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const md = await r.text();
    const title = (md.match(/^#\s+(.+)$/m) || [])[1] || ('第 ' + n + ' 期');
    $('issueContent').innerHTML = `<h1>${esc(title)}</h1><div class="issue-meta">第 ${n} 期 · 来源：ruanyf/weekly · 站内快照（无需访问 GitHub）</div>` + mdToHtml(md);
  } catch (err) {
    $('issueContent').innerHTML = `<h1>第 ${n} 期</h1><p>站内原文加载失败：${esc(err.message)}</p><p>请刷新页面后重试；全部 421 期原文已内置在本站，无需访问 GitHub。</p>`;
  }
}
function closeIssue() { $('issueOverlay').classList.remove('show'); }
function closeModal() { $('modal').classList.remove('show'); }

function toggleFav(id) {
  if (state.favorites.has(id)) state.favorites.delete(id); else state.favorites.add(id);
  localStorage.setItem('weekly-favs', JSON.stringify([...state.favorites]));
  updateFavCount(); render();
  toast(state.favorites.has(id)?'已加入收藏':'已取消收藏');
}
function updateFavCount() { $('favCount').textContent = state.favorites.size; }
function showFavorites() {
  if (!state.favorites.size) { toast('还没有收藏条目'); return; }
  switchTab('nav');
  const list = entries().filter(e=>state.favorites.has(e.id));
  $('cards').innerHTML = list.map(e=>cardHtml(e,'')).join('');
  $('resultInfo').textContent = `我的收藏 · ${list.length} 条`;
  $('loadMoreWrap').style.display='none';
}
function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme');
  if (cur==='dark') { document.documentElement.removeAttribute('data-theme'); localStorage.setItem('weekly-theme','light'); }
  else { document.documentElement.setAttribute('data-theme','dark'); localStorage.setItem('weekly-theme','dark'); }
}
let toastTimer;
function toast(msg) {
  const t = $('toast'); t.textContent=msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.remove('show'), 2000);
}

startApp();
