/* ============================================================
   Agent Builder · app orchestration
   Stage machine (seed → plan → test → deploy → live),
   chat, persona governance, and the deploy roll-up gate.
   ============================================================ */
(function () {
const { ICONS, TOOLS, PERSONAS, PBY, resolvePerm, grant, planTools, draftPlan, redraftPlan } = window.BD;
const $ = s => document.querySelector(s);
const el = (t,c,h) => { const e=document.createElement(t); if(c)e.className=c; if(h!=null)e.innerHTML=h; return e; };
const esc = s => (s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

const ORDER = ['seed','plan','test','deploy'];
const STAGE_LABEL = { seed:'Seed', plan:'Plan', test:'Test', deploy:'Deploy' };

let stage = 'seed';
let persona = PBY['cx'];      // default: Theo, CX Lead — the "Tuesday afternoon" builder
let plan = null;
let busy = false;
let agentId = 'AGT-' + Math.floor(2200 + Math.random()*700);
let deployResult = null;   // server response from /api/builder/deploy

/* ---------------- HEADER: stages ---------------- */
function renderStages(){
  const host = $('#stages'); host.innerHTML = '';
  const cur = stage === 'live' ? ORDER.length : ORDER.indexOf(stage);
  ORDER.forEach((s, i) => {
    if (i > 0){ const sep = el('div','stage-sep' + (i <= cur ? ' done':'')); host.appendChild(sep); }
    const st = el('div','stage' + (i < cur ? ' done' : i === cur ? ' active':''));
    const dot = i < cur ? ICONS.check : String(i+1);
    st.innerHTML = `<span class="sdot">${dot}</span><span class="lbl">${STAGE_LABEL[s]}</span>`;
    host.appendChild(st);
  });
}

/* ---------------- HEADER: persona ---------------- */
function renderPersonaChip(){
  const chip = $('#personaChip');
  chip.innerHTML =
    `<span class="persona-av" style="background:${persona.color}">${persona.initials}</span>
     <span class="persona-meta"><b>${esc(persona.name)}</b><i>${esc(persona.role)}</i></span>
     <svg class="caret" viewBox="0 0 24 24" fill="none"><path d="M6 9l6 6 6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  chip.onclick = togglePersonaPop;
}
let pop;
function togglePersonaPop(e){
  e.stopPropagation();
  if (pop){ pop.remove(); pop = null; return; }
  pop = el('div','persona-pop');
  pop.innerHTML = `<div class="ph">Building as</div>` + PERSONAS.map(p =>
    `<button class="persona-opt${p.id===persona.id?' sel':''}" data-id="${p.id}">
       <span class="persona-av" style="background:${p.color}">${p.initials}</span>
       <span class="po-meta"><b>${esc(p.name)}</b><i>${esc(p.role)}</i><span class="po-scope">${esc(p.scope)}</span></span>
       <span class="po-check">${ICONS.check}</span>
     </button>`).join('');
  document.body.appendChild(pop);
  pop.querySelectorAll('.persona-opt').forEach(b => b.onclick = () => selectPersona(b.dataset.id));
  setTimeout(() => document.addEventListener('click', closePop), 0);
}
function closePop(){ if (pop){ pop.remove(); pop = null; } document.removeEventListener('click', closePop); }
function selectPersona(id){
  if (id === persona.id) { closePop(); return; }
  persona = PBY[id]; closePop(); renderPersonaChip();
  if (plan && stage === 'plan'){ window.PLAN.setPersona(persona); }
  if (stage === 'deploy'){ renderGate(); }
  chatEvent('ok', `Now building as <b>${esc(persona.name)}</b> · ${esc(persona.role)}`);
}

/* ---------------- CHAT ---------------- */
function addMsg(role, html){
  const m = $('#msgs');
  const row = el('div','msg ' + role);
  row.innerHTML = `<div class="bubble">${html}</div>`;
  m.appendChild(row); scrollChat();
  return row;
}
function chatEvent(kind, html){
  const ic = kind === 'ok' ? ICONS.check : kind === 'warn' ? ICONS.shield : ICONS.lock;
  const row = el('div','chat-event ' + kind);
  row.innerHTML = `<span class="ce-ic">${ic}</span><span>${html}</span>`;
  $('#msgs').appendChild(row); scrollChat();
  return row;
}
function typing(){
  const row = el('div','msg assistant');
  row.id = 'typing';
  row.innerHTML = `<div class="bubble"><span class="typing"><i></i><i></i><i></i></span></div>`;
  $('#msgs').appendChild(row); scrollChat();
}
function untype(){ const t = $('#typing'); if (t) t.remove(); }
function scrollChat(){ const m = $('#msgs'); m.scrollTop = m.scrollHeight; }
const wait = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- SEED stage ---------------- */
const SEEDS = [
  { t:'Recover a late route', s:'When a route falls behind, reassign it to a faster nearby driver and tell ground ops.' },
  { t:'Cover an offline driver', s:'If a driver goes offline mid-route, hand their remaining stops to the closest available driver and update status.' },
  { t:'Expedite at-risk deliveries', s:'Reassign the most at-risk routes to faster drivers, mark them expedited, and post the handoff to ground ops.' },
];
function renderSeedHero(){
  planMode(false);
  const w = $('#workInner');
  w.innerHTML =
    `<div class="seed-hero">
       <div class="seed-kicker">Agent Builder</div>
       <h1>Build an agent that<br><em>acts on your operation</em>.</h1>
       <p class="lede">Describe the job in plain language. I'll draft a plan you can read, comment on, and test — then you decide when it goes live. Identity, audit, and rollback are handled for you.</p>
       <div class="seed-flow">
         <span class="sf-step"><span class="n">1</span>Seed the idea</span>
         ${arrow()}<span class="sf-step"><span class="n">2</span>Review the plan</span>
         ${arrow()}<span class="sf-step"><span class="n">3</span>Test it</span>
         ${arrow()}<span class="sf-step"><span class="n">4</span>Deploy</span>
       </div>
     </div>`;
}
function arrow(){ return `<svg viewBox="0 0 24 24" fill="none"><path d="M5 12h13M13 6l6 6-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`; }

function renderSeedChips(){
  const wrap = el('div','seed-chips');
  SEEDS.forEach(sd => {
    const c = el('button','seed-chip', `<b>${esc(sd.t)}</b>${esc(sd.s)}`);
    c.onclick = () => { if (busy) return; submitText(sd.s); };
    wrap.appendChild(c);
  });
  $('#msgs').appendChild(wrap);
  return wrap;
}

/* ---------------- send / route by stage ---------------- */
function submitText(text){
  text = (text||'').trim();
  if (!text || busy) return;
  addMsg('user', esc(text));
  if (stage === 'seed') handleSeed(text);
  else if (stage === 'plan') handlePlanMessage(text);
  else addMsg('assistant', stageNudge());
}
function stageNudge(){
  if (stage === 'test') return `I'm running the agent against sandboxed systems right now — hang tight, the results are streaming on the right.`;
  if (stage === 'deploy') return `We're at the final gate. Review what the agent is allowed to write on the right, then deploy when you're ready.`;
  return `Your agent is live. Open the <b>Fleet sim</b> to watch it work, or start another build.`;
}

async function handleSeed(text){
  busy = true; setComposer(false);
  document.querySelectorAll('.seed-chips').forEach(n => n.remove());
  typing();
  plan = await draftPlan(text);
  await wait(380);
  untype();
  stage = 'plan'; renderStages();
  const tools = planTools(plan, persona.id);
  const blocked = tools.filter(t => t.perm.state === 'bad');
  const writeTools = tools.filter(t => t.access === 'write').map(t => `<code>${t.tool}</code>`);
  addMsg('assistant',
    `<p>Here's how I'd build <b>${esc(plan.name)}</b>. It watches <code>route_database</code>, and when a route slips it writes the fix into ${writeTools.join(' and ') || 'your systems'} and notifies ground ops.</p>
     <p>The full plan is on the right — <b>highlight any line to comment</b>, and I'll redraft.</p>`);
  if (blocked.length){
    chatEvent('warn',
      `As <b>${esc(persona.name)}</b> (${esc(persona.role)}) you can read everything, but writing to <b>${esc(blocked[0].tool)}</b> needs a Platform admin's sign-off. I've flagged it on each step — you can request approval at the deploy gate.`);
  }
  window.PLAN.mount($('#workInner'), plan, persona, { onApprove: handleApprove, onSubmitFeedback: handleSubmitFeedback });
  planMode(true);
  busy = false; setComposer(true);
}

async function handlePlanMessage(text){
  busy = true; setComposer(false);
  typing();
  plan = await redraftPlan(plan, [{ quote:'(overall direction)', note:text }]);
  await wait(360); untype();
  addMsg('assistant', `<p>Updated the plan to reflect that. Take another look on the right — comment again if anything's still off, or approve it to build.</p>`);
  window.PLAN.update(plan, persona);
  busy = false; setComposer(true);
}

async function handleSubmitFeedback(comments){
  if (busy) return;
  busy = true; setComposer(false);
  window.PLAN.closePanel();
  const noted = comments.filter(c => (c.note||'').trim());
  const list = (noted.length ? noted : comments).slice(0,3)
    .map(c => `<p>“${esc((c.note||c.quote).slice(0,90))}”</p>`).join('');
  addMsg('user', `<b style="font-weight:700">${comments.length} comment${comments.length>1?'s':''} on the plan</b>${list}`);
  typing();
  plan = await redraftPlan(plan, comments);
  await wait(420); untype();
  addMsg('assistant', `<p>Reworked the plan around your notes. The changed sections are live on the right — the file's marked <b>edited</b>. Comment again, or approve to build and test.</p>`);
  window.PLAN.update(plan, persona);
  busy = false; setComposer(true);
}

/* ---------------- TEST stage ---------------- */
async function handleApprove(){
  if (busy) return;
  busy = true; setComposer(false);
  window.PLAN.lock();          // keep the plan open & visible, just stop editing
  addMsg('user', `Looks right — build it.`);
  typing(); await wait(480); untype();
  addMsg('assistant', `<p>Building it now. I'll run the agent against <b>sandboxed copies</b> of your systems — every action is tested and rolled back, so nothing touches production. Here's what I checked, with the details one tap away:</p>`);
  stage = 'test'; renderStages();
  window.TEST.run($('#msgs'), plan, persona, handleTested);
}
async function handleTested(){
  await wait(260);
  addMsg('assistant', `<p>Everything passed — the agent recovered the route, updated the driver, and posted the handoff to <code>#ground-ops</code>, all reversibly. <b>Nothing touched production.</b></p><p>One last step: confirm what it's allowed to write for real.</p>`);
  stage = 'deploy'; renderStages();
  planMode(false);
  renderGate();
  busy = false; setComposer(true);
}

/* ---------------- DEPLOY gate ---------------- */
let approving = false;
function renderGate(){
  const w = $('#workInner');
  const tools = planTools(plan, persona.id);
  const blocked = tools.filter(t => t.perm.state === 'bad');
  const writeTools = tools.filter(t => t.access === 'write');

  const rows = writeTools.length ? writeTools : tools;
  w.innerHTML =
    `<div class="gate-wrap">
       <div class="gate-head">
         <div class="gk">Final gate</div>
         <h1>Confirm what ${esc(plan.name)} can write</h1>
         <p>Reading is always allowed. These are the <b>writes</b> the agent will make into systems of record once live. The platform enforces this for you — you can't ship a write you're not cleared for.</p>
       </div>
       <div class="gate-card" id="gateCard"></div>
     </div>`;
  const card = $('#gateCard');
  rows.forEach(t => {
    const T = TOOLS[t.tool];
    const row = el('div','gate-row');
    row.dataset.tool = t.tool;
    row.innerHTML =
      `<div class="gate-ic">${T.icon}</div>
       <div class="gate-info"><b>${esc(T.label)}</b><span>${t.access === 'write' ? gateDesc(t.tool) : T.desc}</span></div>
       <div class="gate-state">${gateState(t)}</div>`;
    card.appendChild(row);
  });

  // foot
  const foot = el('div','gate-foot ' + (blocked.length ? 'blocked' : 'ready'));
  if (blocked.length){
    foot.innerHTML =
      `<div class="gf-txt">${ICONS.lock}<span><b style="font-weight:700">Deploy is blocked.</b> ${esc(blocked.map(b=>b.tool).join(', '))} ${blocked.length>1?'writes':'write'} need a Platform admin's approval for <b>${esc(persona.name)}</b>.</span></div>
       <button class="btn btn-accent" id="reqApproval">Request approval</button>`;
  } else {
    foot.innerHTML =
      `<div class="gf-txt">${ICONS.shield}<span>All writes are cleared. The agent deploys with a scoped identity, full audit, and 30-minute rollback.</span></div>
       <button class="btn btn-ok" id="deployBtn">${ICONS.check}Deploy agent</button>`;
  }
  card.appendChild(foot);

  const rb = $('#reqApproval'); if (rb) rb.onclick = () => requestApproval(blocked);
  const db = $('#deployBtn'); if (db) db.onclick = deploy;
}
function gateDesc(tool){
  if (tool === 'salesforce') return 'Reassign route · update driver status (system of record)';
  if (tool === 'slack') return 'Post the handoff to #ground-ops';
  return TOOLS[tool].desc;
}
function gateState(t){
  if (t.access !== 'write') return `<span class="perm ok">${ICONS.check}Read</span>`;
  if (t.perm.state === 'ok') return `<span class="perm ok" data-reason="${esc(t.perm.reason)}">${ICONS.check}${t.perm.label}</span>`;
  return `<span class="perm bad" data-reason="${esc(t.perm.reason)}">${ICONS.x}Needs approval</span>`;
}

async function requestApproval(blocked){
  if (approving) return; approving = true;
  const btn = $('#reqApproval');
  if (btn){ btn.disabled = true; btn.innerHTML = `<span class="spin-inline"></span>Waiting on admin…`; }
  // flip blocked rows to pending
  blocked.forEach(b => {
    const row = document.querySelector(`.gate-row[data-tool="${b.tool}"] .gate-state`);
    if (row) row.innerHTML = `<span class="perm warn"><span class="approval-spin"></span>Pending</span>`;
  });
  chatEvent('warn', `Approval requested from <b>Platform admin</b> (Dana K.) for ${esc(blocked.map(b=>b.tool).join(', '))} write.`);
  await wait(2600);
  blocked.forEach(b => grant(persona.id, b.tool));
  chatEvent('ok', `<b>Dana K.</b> approved <b>${esc(blocked.map(b=>b.tool).join(', '))}</b> write for this agent. Scope granted for ${esc(persona.name)}.`);
  approving = false;
  renderGate();
}

async function deploy(){
  const btn = $('#deployBtn');
  if (btn){ btn.disabled = true; btn.innerHTML = `<span class="spin-inline"></span>Deploying…`; }
  const tools = planTools(plan, persona.id);
  const writes = tools.filter(t => t.access === 'write').map(t => t.tool);
  deployResult = null;
  try {
    const res = await fetch('/api/builder/deploy', {
      method:'POST', headers:{ 'Content-Type':'application/json' },
      body: JSON.stringify({ plan, personaId: persona.id, writes }),
    });
    if (res.ok){
      const data = await res.json();
      if (data && data.ok){ deployResult = data; if (data.agentId) agentId = data.agentId; }
    }
  } catch (e) { /* the sim wiring degrades gracefully — still show the deployed card */ }
  if (!deployResult) await wait(900);   // keep the deploy beat if the API was unavailable
  stage = 'live'; renderStages();
  renderDeployed();
  addMsg('assistant', `<p><b>${esc(plan.name)}</b> is live in the fleet and watching <code>route_database</code>. The next time a route slips, it'll act and post the handoff to <code>#ground-ops</code> — with a 90-second window for a human to override.</p><p>You can watch it work in the <b>Fleet sim</b>.</p>`);
}

function renderDeployed(){
  const tools = planTools(plan, persona.id);
  const writeList = tools.filter(t => t.access === 'write').map(t => `<code>${esc(t.tool)}</code>`).join(' ');
  // Prefer the server's authoritative owner + trigger; fall back to the local persona.
  const ownerName = deployResult && deployResult.ownerName ? deployResult.ownerName : persona.name;
  const ownerRole = deployResult && deployResult.ownerRole ? deployResult.ownerRole : persona.role;
  const triggerTxt = deployResult && deployResult.triggerSummary ? deployResult.triggerSummary : 'Route ETA slips &gt;20 min';
  const w = $('#workInner');
  w.innerHTML =
    `<div class="deployed">
       <div class="dp-badge">${ICONS.check}</div>
       <h1>${esc(plan.name)} is live</h1>
       <p>Deployed with a scoped identity, full audit trail, and one-tap rollback. You never had to wire up any of it.</p>
       <div class="deployed-card">
         <div class="dc-row"><span class="k">Agent</span><span class="v">${esc(plan.name)} · <code>${esc(agentId)}</code></span></div>
         <div class="dc-row"><span class="k">Owner</span><span class="v"><span class="persona-av" style="background:${persona.color};width:20px;height:20px;font-size:10px">${persona.initials}</span>${esc(ownerName)} · ${esc(ownerRole)}</span></div>
         <div class="dc-row"><span class="k">Trigger</span><span class="v" style="font-weight:500">${triggerTxt}</span></div>
         <div class="dc-row"><span class="k">Writes to</span><span class="v">${writeList || '<code>—</code>'}</span></div>
         <div class="dc-row"><span class="k">Safeguards</span><span class="v" style="font-weight:500">Audit log · 30-min rollback · 90s override</span></div>
         <div class="dc-row"><span class="k">Status</span><span class="v"><span class="live-dot"></span>Live</span></div>
       </div>
       <div class="deployed-foot">
         <a class="btn btn-accent" href="/sim" target="_top">Watch it in the Fleet sim &rarr;</a>
         <button class="btn btn-ghost" id="buildAnother">Build another agent</button>
       </div>
     </div>`;
  const ba = $('#buildAnother'); if (ba) ba.onclick = resetAll;
}

function resetAll(){
  stage = 'seed'; plan = null; deployResult = null; agentId = 'AGT-' + Math.floor(2200 + Math.random()*700);
  renderStages();
  $('#msgs').innerHTML = '';
  renderSeedHero();
  introChat();
  setComposer(true);
}

/* ---------------- composer ---------------- */
function planMode(on){ const w = $('#workInner'); if (w) w.classList.toggle('plan-mode', on); }
function setComposer(on){
  const ta = $('#composer'), btn = $('#send');
  ta.disabled = !on; btn.disabled = !on;
  ta.placeholder = on
    ? (stage === 'seed' ? 'Describe the agent you want to build…'
      : stage === 'plan' ? 'Reply, or highlight a line in the plan to comment…'
      : 'Message the builder…')
    : 'Working…';
  if (on) setTimeout(() => ta.focus(), 50);
}

/* ---------------- intro ---------------- */
function introChat(){
  addMsg('assistant',
    `<p>Hi ${esc(persona.name)} — I'll help you build an agent that takes action on your routes.</p>
     <p>Tell me what you want it to do, or start from one of these:</p>`);
  renderSeedChips();
}

/* ---------------- init ---------------- */
function init(){
  renderStages();
  renderPersonaChip();
  renderSeedHero();
  introChat();
  const ta = $('#composer'), btn = $('#send');
  btn.onclick = () => { submitText(ta.value); ta.value=''; ta.style.height='auto'; };
  ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); submitText(ta.value); ta.value=''; ta.style.height='auto'; } });
  ta.addEventListener('input', () => { ta.style.height='auto'; ta.style.height = Math.min(140, ta.scrollHeight)+'px'; });
}
document.addEventListener('DOMContentLoaded', init);
})();
