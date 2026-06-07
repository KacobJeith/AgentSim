/* ============================================================
   Agent Builder · plan document renderer
   Plain markdown (Antigravity-leaning): systems as a table,
   a simple trigger callout, a top toolbar (no sticky footer),
   and margin comment cards that feed the LLM re-draft.
   ============================================================ */
(function () {
const { ICONS, TOOLS, resolvePerm, planTools } = window.BD;
const esc = s => (s||'').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const el = (t, c, h) => { const e = document.createElement(t); if (c) e.className = c; if (h!=null) e.innerHTML = h; return e; };
const trim = (s, n) => { s = s||''; return s.length > n ? s.slice(0, n) + '\u2026' : s; };
function mdInline(s){ return esc(s)
  .replace(/`([^`]+)`/g,'<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>'); }

const FILE_IC = `<svg viewBox="0 0 24 24" fill="none"><path d="M6 3h7l5 5v13H6V3Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M13 3v5h5" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

let host, plan, persona, handlers;
let comments = [];          // { id, quote, note, hlEl }
let editedFlag = false;
let upHandler = null, selPop = null;

/* ---------------- inline tool + permission ---------------- */
function toolInline(id){ const T = TOOLS[id]; return `<span class="tk"><span class="ti">${T.icon}</span><code>${esc(T.label)}</code></span>`; }
function permInline(perm){
  if (perm.state === 'ok') return `<span class="pm ok" data-reason="${esc(perm.reason)}">\u2713 allowed</span>`;
  return `<span class="pm bad" data-reason="${esc(perm.reason)}">\u2717 needs approval</span>`;
}
function permCell(perm){
  if (perm.state === 'ok') return `<span class="pm ok" data-reason="${esc(perm.reason)}">\u2713 Allowed</span>`;
  return `<span class="pm bad" data-reason="${esc(perm.reason)}">\u2717 Needs approval</span>`;
}

/* ---------------- render ---------------- */
function render(){
  clearCards();
  host.innerHTML = '';
  const wrap = el('div','doc-wrap');
  const tools = planTools(plan, persona.id);

  // top toolbar
  const tb = el('div','doc-toolbar');
  tb.innerHTML =
    `<div class="fname">${FILE_IC}<span>${esc(slug(plan.name))}.plan.md</span>${editedFlag?'<span class="edited">· edited</span>':''}</div>
     <div class="tb-actions" id="tbActions"></div>`;
  wrap.appendChild(tb);

  const doc = el('div','doc');
  const md = el('div','md'); md.id = 'planMd';

  md.appendChild(el('h1', null, esc(plan.name)));
  md.appendChild(el('p','sum', `<span data-cmt>${esc(plan.summary)}</span>`));

  // trigger (kept)
  const trig = el('div','trigger');
  trig.innerHTML =
    `<div class="lbl">Trigger</div>
     <p data-cmt>${mdInline(plan.trigger.text)}</p>
     <div class="meta">${toolInline(plan.trigger.tool)} <span class="acc">${plan.trigger.access}</span> <span class="sep">·</span> ${permInline(resolvePerm(persona.id, plan.trigger.tool, plan.trigger.access))}</div>`;
  md.appendChild(trig);

  // systems table
  md.appendChild(el('h2', null, 'Systems it touches'));
  const table = el('table','sys-table');
  table.innerHTML =
    `<thead><tr><th>System</th><th>Access</th><th>Can automate?</th></tr></thead>
     <tbody>${tools.map(t => { const T = TOOLS[t.tool]; return `<tr>
          <td><div class="sys-name"><span class="ti">${T.icon}</span><code>${esc(T.label)}</code></div></td>
          <td class="acc-col">${t.access}</td>
          <td>${permCell(t.perm)}</td>
        </tr>`; }).join('')}</tbody>`;
  md.appendChild(table);

  // steps
  md.appendChild(el('h2', null, 'Steps'));
  const ol = el('ol','steps-md');
  plan.steps.forEach(s => {
    const perm = resolvePerm(persona.id, s.tool, s.access);
    const li = el('li');
    li.innerHTML =
      `<span data-cmt><strong>${esc(s.title)}</strong> — <span class="st-detail">${mdInline(s.detail)}</span></span>
       <div class="st-meta">${toolInline(s.tool)} <span class="acc">${s.access}</span> <span class="sep">·</span> ${permInline(perm)}</div>`;
    ol.appendChild(li);
  });
  md.appendChild(ol);

  // guardrails
  if (plan.guardrails && plan.guardrails.length){
    md.appendChild(el('h2', null, 'Guardrails the platform enforces'));
    const ul = el('ul');
    plan.guardrails.forEach(g => ul.appendChild(el('li', null, `<span data-cmt>${mdInline(g)}</span>`)));
    md.appendChild(ul);
  }
  // won't do
  if (plan.wontdo && plan.wontdo.length){
    md.appendChild(el('h2', null, 'What it will never do'));
    const ul = el('ul');
    plan.wontdo.forEach(g => ul.appendChild(el('li', null, `<span data-cmt>${mdInline(g)}</span>`)));
    md.appendChild(ul);
  }

  doc.appendChild(md);
  wrap.appendChild(doc);
  host.appendChild(wrap);

  renderToolbar();
  wireSelection(md);
}

function slug(s){ return (s||'plan').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''); }

/* ---------------- toolbar actions ---------------- */
function renderToolbar(){
  const acts = document.getElementById('tbActions');
  if (!acts) return;
  const n = comments.length;
  acts.innerHTML =
    (n ? `<button class="btn btn-ghost btn-sm" id="btnFeedback">Redraft with ${n} comment${n>1?'s':''}</button>` : '')
    + `<button class="btn btn-primary btn-sm" id="btnApprove">Approve &amp; build</button>`;
  const fb = document.getElementById('btnFeedback');
  if (fb) fb.onclick = () => handlers.onSubmitFeedback(comments.slice());
  document.getElementById('btnApprove').onclick = () => handlers.onApprove();
}

/* ---------------- highlight-to-comment ---------------- */
function wireSelection(md){
  if (upHandler) document.removeEventListener('mouseup', upHandler);
  upHandler = function(e){
    if (selPop && selPop.contains(e.target)) return;
    setTimeout(() => {
      const sel = window.getSelection();
      removePop();
      if (!sel || sel.isCollapsed) return;
      const text = sel.toString().trim();
      if (text.length < 2) return;
      const range = sel.getRangeAt(0);
      if (!md.contains(range.commonAncestorContainer)) return;
      showPop(range.cloneRange(), text, range.getBoundingClientRect());
    }, 10);
  };
  document.addEventListener('mouseup', upHandler);
}
function showPop(range, text, rect){
  removePop();
  selPop = el('div','sel-pop', `<button id="popCmt">${ICONS.pen}Comment</button><div class="arr"></div>`);
  document.body.appendChild(selPop);
  const pr = selPop.getBoundingClientRect();
  let left = rect.left + rect.width/2 - pr.width/2;
  left = Math.max(8, Math.min(window.innerWidth - pr.width - 8, left));
  let top = rect.top - pr.height - 9;
  if (top < 8) top = rect.bottom + 9;
  selPop.style.left = left + 'px';
  selPop.style.top = top + 'px';
  const btn = selPop.querySelector('#popCmt');
  btn.addEventListener('mousedown', e => e.preventDefault());   // keep the selection alive
  btn.onclick = () => {
    const hl = highlightRange(range, text);
    addComment(text, hl);
    removePop();
    const s = window.getSelection(); if (s) s.removeAllRanges();
  };
}
function removePop(){ if (selPop){ selPop.remove(); selPop = null; } }
function highlightRange(range){
  const span = el('span','cmt-hl');
  try { range.surroundContents(span); return span; }
  catch (e) {
    try { span.appendChild(range.extractContents()); range.insertNode(span); return span; }
    catch (e2) { return null; }
  }
}

/* ---------------- margin comment cards ---------------- */
function addComment(quote, hlEl){
  const id = 'c' + Math.random().toString(36).slice(2,7);
  const c = { id, quote, note:'', hlEl };
  if (hlEl){ hlEl.dataset.cid = id; hlEl.onclick = () => focusCard(id); }
  comments.push(c);
  renderCard(c, true);
  renderToolbar();
  requestAnimationFrame(layoutComments);
}
function renderCard(c, focus){
  const workEl = document.querySelector('.work');
  if (!workEl) return;
  const card = el('div','cmt-card'); card.id = 'cmt_' + c.id;
  card.innerHTML =
    `<div class="cq"><i></i><span>${esc(trim(c.quote, 64))}</span></div>
     <textarea placeholder="Add a comment\u2026" rows="1"></textarea>
     <div class="cc-foot"><button class="cc-btn del" title="Delete">${ICONS.x}</button></div>`;
  const ta = card.querySelector('textarea');
  ta.value = c.note;
  ta.oninput = () => { c.note = ta.value; autoGrow(ta); layoutComments(); };
  ta.onfocus = () => { card.classList.add('focus'); if (c.hlEl) c.hlEl.classList.add('focus'); };
  ta.onblur  = () => { card.classList.remove('focus'); if (c.hlEl) c.hlEl.classList.remove('focus'); };
  card.querySelector('.del').onclick = () => removeComment(c.id);
  workEl.appendChild(card);
  autoGrow(ta);
  if (focus) setTimeout(() => ta.focus(), 60);
}
function focusCard(id){ const card = document.getElementById('cmt_' + id); if (card){ card.querySelector('textarea').focus(); } }
function removeComment(id){
  const c = comments.find(x => x.id === id);
  if (c && c.hlEl){ const t = document.createTextNode(c.hlEl.textContent); c.hlEl.replaceWith(t); }
  const card = document.getElementById('cmt_' + id); if (card) card.remove();
  comments = comments.filter(x => x.id !== id);
  renderToolbar(); layoutComments();
}
function autoGrow(ta){ ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; }

function layoutComments(){
  const workEl = document.querySelector('.work');
  const inner = document.querySelector('.work-inner');
  if (!workEl || !inner) return;
  const wRect = workEl.getBoundingClientRect();
  const iRect = inner.getBoundingClientRect();
  const docw = document.querySelector('.doc-wrap');
  const aRect = docw ? docw.getBoundingClientRect() : iRect;
  const gap = 20, cardW = 240;
  const rightSpace = wRect.right - aRect.right;
  let left;
  if (rightSpace >= cardW + gap + 8) left = (aRect.right - wRect.left) + gap;
  else left = Math.max(10, wRect.width - cardW - 14);
  const items = comments
    .filter(c => c.hlEl && document.getElementById('cmt_' + c.id))
    .map(c => ({ c, top: c.hlEl.getBoundingClientRect().top - wRect.top + workEl.scrollTop }))
    .sort((a,b) => a.top - b.top);
  let last = -9999;
  for (const it of items){
    const card = document.getElementById('cmt_' + it.c.id);
    let t = Math.max(it.top, last + 8);
    card.style.left = left + 'px';
    card.style.width = cardW + 'px';
    card.style.top = t + 'px';
    last = t + card.offsetHeight;
  }
}
function clearCards(){
  document.querySelectorAll('.cmt-card').forEach(n => n.remove());
  comments = [];
}
window.addEventListener('resize', () => layoutComments());

/* ---------------- public API ---------------- */
window.PLAN = {
  mount(container, p, pers, h){
    host = container; plan = p; persona = pers; handlers = h;
    editedFlag = false; clearCards();
    render();
  },
  update(p, pers){ plan = p; persona = pers; editedFlag = !!p._redrafted; clearCards(); render(); },
  setPersona(pers){ persona = pers; render(); },
  getComments(){ return comments.slice(); },
  teardown(){ clearCards(); removePop(); if (upHandler) document.removeEventListener('mouseup', upHandler); },
  lock(){
    clearCards(); removePop();
    if (upHandler){ document.removeEventListener('mouseup', upHandler); upHandler = null; }
    const acts = document.getElementById('tbActions');
    if (acts) acts.innerHTML = `<span class="tb-locked">${ICONS.check} Approved · testing</span>`;
  },
  closePanel(){ /* no-op (margin cards) */ },
};
})();
