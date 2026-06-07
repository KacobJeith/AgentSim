/* ============================================================
   Agent Builder · app orchestration
   Conversational stage machine (seed → plan → test → deploy → live),
   grounded in the live fleet, persona governance, and the deploy gate.
   ============================================================ */
(function () {
const { ICONS, TOOLS, PERSONAS, PBY, resolvePerm, grant, planTools, converse, normalize } = window.BD;
const $ = s => document.querySelector(s);
const el = (t,c,h) => { const e=document.createElement(t); if(c)e.className=c; if(h!=null)e.innerHTML=h; return e; };
const esc = s => (s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const stripHtml = s => (s||'').replace(/<[^>]+>/g,'').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"');

const ORDER = ['seed','plan','test','deploy'];
const STAGE_LABEL = { seed:'Seed', plan:'Plan', test:'Test', deploy:'Deploy' };

let stage = 'seed';
let persona = PBY['cx'];      // default: Theo, CX Lead — the "Tuesday afternoon" builder
let plan = null;
let busy = false;
let agentId = 'AGT-' + Math.floor(2200 + Math.random()*700);
let deployResult = null;   // server response from /api/builder/deploy
let history = [];          // [{role:'user'|'assistant', content}] sent to the LLM
let ctx = null;            // live fleet summary from /api/builder/context
let editingConversationId = null; // set when re-opening a deployed agent (redeploy in place)
let editingAgentDbId = null;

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
  { t:'Flag behind-pace routes', s:'Watch the fleet and flag any route whose pace drops below 45% so ground ops sees it early.' },
  { t:'Text customers on failure', s:'When a delivery fails, send the customer an SMS with the new status.' },
  { t:'Recover late routes', s:'When a route falls behind, reassign it to a faster driver to recover the ETA.' },
  { t:'Stress-test the fleet', s:'On a schedule, inject delivery failures on a few random routes to see how the fleet copes.' },
];
function renderSeedHero(){
  planMode(false);
  const w = $('#workInner');
  w.innerHTML =
    `<div class="seed-hero">
       <div class="seed-kicker">Agent Builder${heroStat()}</div>
       <h1>Build an agent that<br><em>acts on your fleet</em>.</h1>
       <p class="lede">Describe the job in plain language. I'm watching the live fleet, so I can ground the plan in real routes — you read it, comment, and test before it goes live. Identity, audit, and rollback are handled for you.</p>
       <div class="seed-flow">
         <span class="sf-step"><span class="n">1</span>Seed the idea</span>
         ${arrow()}<span class="sf-step"><span class="n">2</span>Review the plan</span>
         ${arrow()}<span class="sf-step"><span class="n">3</span>Test it</span>
         ${arrow()}<span class="sf-step"><span class="n">4</span>Deploy</span>
       </div>
     </div>`;
}
function heroStat(){
  if (!ctx || !ctx.laneCount) return '';
  const slow = (ctx.slowest || []).filter(r => r.pct < 60).length;
  return ` · <span class="hero-live">${ctx.laneCount} routes live${slow ? ` · ${slow} running slow` : ''}</span>`;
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
  if (stage === 'seed' || stage === 'plan') handleTurn(text);
  else addMsg('assistant', stageNudge());
}
function stageNudge(){
  if (stage === 'test') return `I'm dry-running the agent against the live fleet right now — hang tight, the results are streaming on the right.`;
  if (stage === 'deploy') return `We're at the final gate. Review what the agent is allowed to do on the right, then deploy when you're ready.`;
  return `Your agent is live. Open the <b>Fleet sim</b> to watch it work, or start another build.`;
}

/* ---------------- conversational turn (ask | plan) ---------------- */
async function handleTurn(text){
  busy = true; setComposer(false);
  document.querySelectorAll('.seed-chips').forEach(n => n.remove());
  history.push({ role:'user', content:text });
  typing();
  const res = await converse(history, persona.id);
  await wait(320);
  untype();

  if (res.mode === 'error'){
    history.pop();   // drop the user turn so a retry re-sends cleanly; keep the plan as-is
    chatEvent('warn', res.reply || 'I couldn\u2019t reach the planning model. Your current plan is untouched \u2014 try that again.');
    busy = false; setComposer(true);
    return;
  }

  history.push({ role:'assistant', content: stripHtml(res.reply) });

  if (res.mode === 'ask' || !res.plan){
    addMsg('assistant', `<p>${res.reply}</p>`);
    busy = false; setComposer(true);
    return;
  }

  // plan mode — set/replace the plan and (re)mount the doc
  const firstPlan = !plan;
  plan = res.plan;
  if (stage === 'seed'){ stage = 'plan'; renderStages(); }
  addMsg('assistant', `<p>${res.reply}</p>${firstPlan ? `<p>The full plan is on the right — <b>highlight any line to comment</b>, and I'll redraft.</p>` : ''}`);
  flagBlockedCaps();
  if (firstPlan){
    window.PLAN.mount($('#workInner'), plan, persona, { onApprove: handleApprove, onSubmitFeedback: handleSubmitFeedback });
    planMode(true);
  } else {
    window.PLAN.update(plan, persona);
  }
  busy = false; setComposer(true);
}

function flagBlockedCaps(){
  const blocked = planTools(plan, persona.id).filter(t => t.perm.state === 'bad');
  if (blocked.length){
    chatEvent('warn',
      `As <b>${esc(persona.name)}</b> (${esc(persona.role)}), <b>${esc(TOOLS[blocked[0].tool].label)}</b> needs a Platform admin's sign-off. I've flagged it on each step — you can request approval at the deploy gate.`);
  }
}

async function handleSubmitFeedback(comments){
  if (busy) return;
  busy = true; setComposer(false);
  window.PLAN.closePanel();
  const noted = comments.filter(c => (c.note||'').trim());
  const list = (noted.length ? noted : comments).slice(0,3)
    .map(c => `<p>“${esc((c.note||c.quote).slice(0,90))}”</p>`).join('');
  addMsg('user', `<b style="font-weight:700">${comments.length} comment${comments.length>1?'s':''} on the plan</b>${list}`);
  // synthesize a feedback message carrying the current plan + the notes
  const fb = comments.map((c,i) => `${i+1}. On "${c.quote}": ${c.note || '(revise this)'}`).join('\n');
  history.push({ role:'user', content:`Revise the current plan to address this feedback, keeping what wasn't mentioned:\n${fb}\n\nCurrent plan: ${JSON.stringify(slimPlan(plan))}` });
  typing();
  const res = await converse(history, persona.id);
  await wait(380); untype();

  if (res.mode === 'error'){
    history.pop();   // keep the existing plan intact; let the user resubmit
    chatEvent('warn', res.reply || 'I couldn\u2019t redraft just now \u2014 your plan is unchanged. Try submitting your comments again.');
    busy = false; setComposer(true);
    return;
  }

  history.push({ role:'assistant', content: stripHtml(res.reply) });
  if (res.plan){ plan = res.plan; window.PLAN.update(plan, persona); flagBlockedCaps(); }
  addMsg('assistant', `<p>${res.reply || 'Reworked the plan around your notes — the changed sections are live on the right.'}</p>`);
  busy = false; setComposer(true);
}
function slimPlan(p){
  return { name:p.name, summary:p.summary, agent:p.agent, trigger:p.trigger,
    steps:p.steps.map(s => ({ title:s.title, detail:s.detail, tool:s.tool })),
    guardrails:p.guardrails, wontdo:p.wontdo };
}

/* ---------------- TEST stage ---------------- */
async function handleApprove(){
  if (busy) return;
  busy = true; setComposer(false);
  window.PLAN.lock();          // keep the plan open & visible, just stop editing
  addMsg('user', `Looks right — build it.`);
  typing(); await wait(420); untype();
  addMsg('assistant', `<p>Building it now. I'll dry-run the agent against the <b>live fleet</b> — every action is simulated and rolled back, so nothing sticks. Here's what I checked, with the details one tap away:</p>`);
  stage = 'test'; renderStages();
  window.TEST.run($('#msgs'), plan, persona, ctx, handleTested);
}
async function handleTested(){
  await wait(240);
  addMsg('assistant', `<p>Everything passed — the agent fired on the right conditions and took its action reversibly. <b>Nothing touched the live fleet.</b></p><p>One last step: confirm what it's allowed to do for real.</p>`);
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
         <h1>Confirm what ${esc(plan.name)} can do</h1>
         <p>Reading telemetry is always allowed. These are the <b>actions</b> the agent will take on the live fleet once deployed. The platform enforces this for you — you can't ship an action your role isn't cleared for.</p>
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
       <div class="gate-info"><b>${esc(T.label)}</b><span>${esc(T.desc)}</span></div>
       <div class="gate-state">${gateState(t)}</div>`;
    card.appendChild(row);
  });

  // foot
  const foot = el('div','gate-foot ' + (blocked.length ? 'blocked' : 'ready'));
  if (blocked.length){
    foot.innerHTML =
      `<div class="gf-txt">${ICONS.lock}<span><b style="font-weight:700">Deploy is blocked.</b> ${esc(blocked.map(b=>TOOLS[b.tool].label).join(', '))} need${blocked.length>1?'':'s'} a Platform admin's approval for <b>${esc(persona.name)}</b>.</span></div>
       <button class="btn btn-accent" id="reqApproval">Request approval</button>`;
  } else {
    foot.innerHTML =
      `<div class="gf-txt">${ICONS.shield}<span>All actions are cleared. The agent deploys with a scoped identity, full audit, and 30-minute rollback.</span></div>
       <button class="btn btn-ok" id="deployBtn">${ICONS.check}Deploy agent</button>`;
  }
  card.appendChild(foot);

  const rb = $('#reqApproval'); if (rb) rb.onclick = () => requestApproval(blocked);
  const db = $('#deployBtn'); if (db) db.onclick = deploy;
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
  blocked.forEach(b => {
    const row = document.querySelector(`.gate-row[data-tool="${b.tool}"] .gate-state`);
    if (row) row.innerHTML = `<span class="perm warn"><span class="approval-spin"></span>Pending</span>`;
  });
  const labels = blocked.map(b => TOOLS[b.tool].label).join(', ');
  chatEvent('warn', `Approval requested from <b>Platform admin</b> (Dana K.) for ${esc(labels)}.`);
  await wait(2400);
  blocked.forEach(b => grant(persona.id, b.tool));
  chatEvent('ok', `<b>Dana K.</b> approved <b>${esc(labels)}</b> for this agent. Scope granted for ${esc(persona.name)}.`);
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
      body: JSON.stringify({ plan, personaId: persona.id, writes, conversationId: editingConversationId || undefined }),
    });
    if (res.ok){
      const data = await res.json();
      if (data && data.ok){ deployResult = data; if (data.agentId) agentId = data.agentId; }
    }
  } catch (e) { /* the sim wiring degrades gracefully — still show the deployed card */ }
  if (!deployResult) await wait(900);   // keep the deploy beat if the API was unavailable
  const wasEditing = !!editingConversationId;
  if (deployResult && deployResult.conversationId) editingConversationId = deployResult.conversationId;
  if (deployResult && deployResult.agentDbId) editingAgentDbId = deployResult.agentDbId;
  stage = 'live'; renderStages();
  renderDeployed(wasEditing);
  const trig = deployResult && deployResult.triggerSummary ? deployResult.triggerSummary : plan.summary;
  const verb = wasEditing ? 'updated and re-deployed' : 'live';
  addMsg('assistant', `<p><b>${esc(plan.name)}</b> is ${verb} in the fleet — ${esc(trig)}. It runs with a 90-second window for a human to override, and you can roll back any action for 30 minutes.</p><p>You can watch it work in the <b>Fleet sim</b>.</p>`);
}

function renderDeployed(wasEditing){
  const tools = planTools(plan, persona.id);
  const writeList = tools.filter(t => t.access === 'write').map(t => `<code>${esc(TOOLS[t.tool].label)}</code>`).join(' ');
  const ownerName = deployResult && deployResult.ownerName ? deployResult.ownerName : persona.name;
  const ownerRole = deployResult && deployResult.ownerRole ? deployResult.ownerRole : persona.role;
  const triggerTxt = deployResult && deployResult.triggerSummary ? deployResult.triggerSummary : (plan.trigger && plan.trigger.text) || plan.summary;
  const w = $('#workInner');
  w.innerHTML =
    `<div class="deployed">
       <div class="dp-badge">${ICONS.check}</div>
       <h1>${esc(plan.name)} ${wasEditing ? 'updated' : 'is live'}</h1>
       <p>${wasEditing ? 'Your changes are live on the same agent — same identity, same audit trail.' : 'Deployed with a scoped identity, full audit trail, and one-tap rollback. You never had to wire up any of it.'}</p>
       <div class="deployed-card">
         <div class="dc-row"><span class="k">Agent</span><span class="v">${esc(plan.name)} · <code>${esc(agentId)}</code></span></div>
         <div class="dc-row"><span class="k">Owner</span><span class="v"><span class="persona-av" style="background:${persona.color};width:20px;height:20px;font-size:10px">${persona.initials}</span>${esc(ownerName)} · ${esc(ownerRole)}</span></div>
         <div class="dc-row"><span class="k">Trigger</span><span class="v" style="font-weight:500">${esc(triggerTxt)}</span></div>
         <div class="dc-row"><span class="k">Acts on</span><span class="v">${writeList || '<code>read-only</code>'}</span></div>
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
  stage = 'seed'; plan = null; deployResult = null; history = []; agentId = 'AGT-' + Math.floor(2200 + Math.random()*700);
  editingConversationId = null; editingAgentDbId = null;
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
  const live = ctx && ctx.laneCount ? ` I can see <b>${ctx.laneCount} routes</b> running live right now.` : '';
  addMsg('assistant',
    `<p>Hi ${esc(persona.name)} — I'll help you build an agent that takes action on your routes.${live}</p>
     <p>Tell me what you want it to do — flag slow routes, message customers, take dispatch action, or stress-test the fleet — or start from one of these:</p>`);
  renderSeedChips();
}

/* ---------------- edit mode (re-open a deployed agent) ---------------- */
async function enterEditMode(id){
  let data = null;
  try {
    const res = await fetch('/api/builder/agent?id=' + encodeURIComponent(id), { cache:'no-store' });
    if (res.ok) data = await res.json();
  } catch (e) { data = null; }
  if (!data || !data.plan) return false;

  persona = PBY[data.personaId] || persona;
  plan = normalize(data.plan);
  editingConversationId = data.conversationId;
  editingAgentDbId = data.agentDbId;

  // Seed the chat history so further edits stay grounded in the existing agent.
  history = [
    { role:'user', content:`I'm editing an existing agent named "${data.name}". Current plan: ${JSON.stringify(slimPlan(plan))}. Help me modify it.` },
    { role:'assistant', content:`Loaded "${data.name}". Tell me what to change.` },
  ];

  stage = 'plan';
  renderStages();
  renderPersonaChip();
  addMsg('assistant',
    `<p>Re-opened <b>${esc(data.name)}</b> — its current plan is on the right.</p>
     <p><b>Highlight any line to comment</b>, or tell me what to change. When it's right, we'll re-test and redeploy onto the same agent.</p>`);
  window.PLAN.mount($('#workInner'), plan, persona, { onApprove: handleApprove, onSubmitFeedback: handleSubmitFeedback });
  planMode(true);
  flagBlockedCaps();
  return true;
}

/* ---------------- init ---------------- */
async function loadContext(){
  try {
    const res = await fetch('/api/builder/context', { cache:'no-store' });
    if (res.ok) ctx = await res.json();
  } catch (e) { ctx = null; }
}
async function init(){
  const editId = new URLSearchParams(location.search).get('agent');
  renderStages();
  renderPersonaChip();
  const ta = $('#composer'), btn = $('#send');
  btn.onclick = () => { submitText(ta.value); ta.value=''; ta.style.height='auto'; };
  ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); submitText(ta.value); ta.value=''; ta.style.height='auto'; } });
  ta.addEventListener('input', () => { ta.style.height='auto'; ta.style.height = Math.min(140, ta.scrollHeight)+'px'; });

  await loadContext();

  // Re-open a deployed agent for editing when ?agent=<id> is present.
  if (editId && await enterEditMode(editId)) { setComposer(true); return; }

  // Fresh build (no agent param, or the fetch failed).
  renderSeedHero();
  introChat();
  if (ctx && ctx.laneCount && stage === 'seed') renderSeedHero();
}
document.addEventListener('DOMContentLoaded', init);
})();
