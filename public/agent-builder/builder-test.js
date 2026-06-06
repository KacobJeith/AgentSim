/* ============================================================
   Agent Builder · in-chat test run
   Composes the agent and dry-runs it against sandboxed systems,
   narrated as friendly, expandable check rows inside the chat
   thread. The plan stays open in the work pane. Deterministic.
   ============================================================ */
(function () {
const { ICONS, TOOLS } = window.BD;
const el = (t,c,h) => { const e=document.createElement(t); if(c)e.className=c; if(h!=null)e.innerHTML=h; return e; };
const esc = s => (s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const wait = ms => new Promise(r => setTimeout(r, ms));
const CHEV = `<svg viewBox="0 0 24 24" fill="none"><path d="M9 6l6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/* mock systems-of-record fixtures for the anchor use case */
const MOCK = {
  route:'RT-4471', commit:'16:40', proj:'17:09', slip:'+29 min', recovered:'16:46',
  oldDriver:{ id:'D-0772', name:'Okonkwo' },
  newDriver:{ id:'D-1183', name:'Alvarez', dist:'4.2 mi', recover:'+6 min' },
  sfRecord:'SFA-22318', sfUndo:'undo_8f3a21',
};

function kv(rows){ return `<div class="tt-kv">` + rows.map(([k,v]) => `<span class="k">${esc(k)}</span>  ${v}`).join('\n') + `</div>`; }
function rolledBack(){ return `<div class="tt-rb">${ICONS.check} Rolled back — 0 writes committed to production</div>`; }

function stepCheck(s){
  const t = s.tool;
  if (t === 'route_database'){
    return { label:'Found a faster driver nearby',
      detail:`<div class="dl">Read <code>route_database</code> and ranked on-shift drivers near the late route by how fast they could recover it.</div>`
        + kv([['ranked','3 drivers within 6 mi'],['best fit',`${MOCK.newDriver.id} · ${MOCK.newDriver.name}`],['distance',MOCK.newDriver.dist],['recovers',`<span class="ch">${MOCK.newDriver.recover}</span>`]]) };
  }
  if (t === 'salesforce' && /status|expedit/i.test(s.title)){
    return { label:'Marked the new driver as expedited',
      detail:`<div class="dl">Exercised the write against the <code>salesforce</code> sandbox, then rolled it back.</div>`
        + kv([['driver',`${MOCK.newDriver.id} ${MOCK.newDriver.name}`],['status',`AVAILABLE <span class="wr">→</span> EXPEDITED`],['undo',MOCK.sfUndo]]) + rolledBack() };
  }
  if (t === 'salesforce'){
    return { label:'Reassigned the route to the new driver',
      detail:`<div class="dl">Exercised the reassignment against the <code>salesforce</code> sandbox — one source of truth updates dispatch, the driver app, and customer ETAs.</div>`
        + kv([['assignment',MOCK.sfRecord],['driver',`${MOCK.oldDriver.name} <span class="wr">→</span> ${MOCK.newDriver.name}`],['eta',`${MOCK.proj} <span class="ch">→ ${MOCK.recovered}</span>`],['undo',MOCK.sfUndo]]) + rolledBack() };
  }
  if (t === 'slack'){
    return { label:'Posted the handoff to #ground-ops',
      detail:`<div class="dl">Drafted the ops message and verified it renders, with a 90-second window for a human to override before anything sticks.</div>`
        + kv([['<span class="wr">#ground-ops</span>',''],['⚡ Route '+MOCK.route+' recovered',''],['',`${MOCK.oldDriver.name} → ${MOCK.newDriver.name} · ETA ${MOCK.proj} → ${MOCK.recovered}`],['',`[ Looks wrong? Undo within 30 min ]`]]) + rolledBack() };
  }
  if (/approv|pause|human|sign.?off/i.test(s.title)){
    return { label:'Paused for a human OK', detail:`<div class="dl">${esc(s.detail)}</div>` };
  }
  return { label:s.title, detail:`<div class="dl">${esc(s.detail)}</div>` };
}

function buildChecks(plan){
  const out = [];
  out.push({ label:'Connected to sandboxed copies of your systems',
    detail:`<div class="dl">Spun up isolated mirrors of every system this agent touches. Nothing in this run can reach production.</div>`
      + kv([['systems','route_database · salesforce · slack'],['mode','sandbox — all writes auto-roll-back']]) });
  out.push({ label:'Caught a route falling behind',
    detail:`<div class="dl">Fed the agent a realistic telemetry stream. The trigger fired exactly once — on a real slip, not noise.</div>`
      + kv([['route',MOCK.route],['committed',MOCK.commit],['projected',`${MOCK.proj} <span class="wr">(${MOCK.slip})</span>`],['fired after','2 telemetry pings']]) });
  plan.steps.forEach(s => out.push(stepCheck(s)));
  if (plan.guardrails && plan.guardrails.length){
    out.push({ label:'Stayed inside every guardrail',
      detail:`<div class="dl">Re-ran the scenario against each platform rule the agent must obey:</div>`
        + `<div class="tt-kv">` + plan.guardrails.map(g => `<span class="ch">✓</span> ${esc(g)}`).join('\n') + `</div>` });
  }
  return out;
}

function scroll(msgsEl){ msgsEl.scrollTop = msgsEl.scrollHeight; }

window.TEST = {
  async run(msgsEl, plan, persona, done){
    let checks;
    try { checks = buildChecks(plan); }
    catch (err) { console.error('[test] buildChecks failed:', err); checks = buildChecks({ steps:[], guardrails:[] }); }
    const card = el('div','msg assistant');
    card.innerHTML =
      `<div class="bubble" style="width:100%">
         <div class="test-thread">
           <div class="tt-head"><span class="tt-status"><span class="tt-spin"></span></span><b>Building &amp; testing the agent</b><span class="tt-sub">route ${MOCK.route}</span></div>
           <div class="tt-checks"></div>
         </div>
       </div>`;
    msgsEl.appendChild(card);
    const list = card.querySelector('.tt-checks');
    scroll(msgsEl);
    await wait(520);

    for (const c of checks){
      try {
        const row = el('div','tt-check');
        row.innerHTML =
          `<button class="tt-row" type="button"><span class="tt-ic"><span class="tt-spin"></span></span><span class="tt-label">${esc(c.label)}</span><span class="tt-chev">${CHEV}</span></button>
           <div class="tt-detail">${c.detail}</div>`;
        list.appendChild(row);
        row.querySelector('.tt-row').onclick = () => row.classList.toggle('open');
        scroll(msgsEl);
        await wait(420 + Math.random()*180);
        const ic = row.querySelector('.tt-ic');
        ic.classList.add('ok'); ic.innerHTML = ICONS.check;
        scroll(msgsEl);
        await wait(110);
      } catch (err) { console.error('[test] check failed:', c && c.label, err); }
    }

    const status = card.querySelector('.tt-status');
    status.style.color = 'var(--ok)'; status.innerHTML = ICONS.check;
    card.querySelector('.tt-head b').textContent = 'All checks passed';
    scroll(msgsEl);
    await wait(360);
    if (done) done();
  },
};
})();
