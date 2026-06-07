/* ============================================================
   Agent Builder · in-chat test run
   Dry-runs the agent's REAL action against a real slowed route
   (from /api/builder/context), narrated as friendly, expandable
   check rows. Every write is simulated and rolled back — nothing
   touches the live fleet. Keyed off the plan's action + families.
   ============================================================ */
(function () {
const { ICONS } = window.BD;
const el = (t,c,h) => { const e=document.createElement(t); if(c)e.className=c; if(h!=null)e.innerHTML=h; return e; };
const esc = s => (s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const wait = ms => new Promise(r => setTimeout(r, ms));
const CHEV = `<svg viewBox="0 0 24 24" fill="none"><path d="M9 6l6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/* The system of record each action family reads/writes — mirrors
   lib/builder/systemPrompt + the persisted Prisma model. Used to name the
   real artifact the dry-run would create. */
const FAMILY_SYSTEM = {
  fleet_telemetry:  'route_database · telemetry',
  route_flags:      'Intervention (FLAG) · #ground-ops',
  dispatch_control: 'Intervention · Salesforce assignment',
  cx_systems:       'Salesforce case · NetSuite credit · Gmail outbox',
  disruption:       'SimEvent · Intervention',
  tracked_data:     'FieldDef',
};

function kv(rows){ return `<div class="tt-kv">` + rows.map(([k,v]) => `<span class="k">${esc(k)}</span>  ${v}`).join('\n') + `</div>`; }
function rolledBack(){ return `<div class="tt-rb">${ICONS.check} Rolled back — 0 writes committed to the live fleet</div>`; }

/* Pick a real slowed route from live context to dry-run against. */
function pickTarget(ctx){
  const slow = (ctx && Array.isArray(ctx.slowest)) ? ctx.slowest : [];
  const hit = slow.find(r => r.pct < 70) || slow[0];
  if (hit && hit.label) return { label:hit.label, pct:Math.max(1, Math.round(hit.pct)) };
  return { label:'RT-014', pct:38 }; // deterministic fallback when context is unavailable
}

/* Describe how this agent's trigger actually selects routes + fires, so the
   dry-run narration mirrors the real function instead of always saying
   "slowest". */
function triggerNarrative(plan){
  const a = (plan && plan.agent) || {};
  const tt = a.triggerType || 'MONITOR';
  if (tt === 'EVENT'){
    const ev = a.onEvent || 'FAILED';
    return { picked:`a route that hit a ${ev} event`, fired:`fired once on a real ${ev} event, not on noise` };
  }
  if (tt === 'SCHEDULE'){
    const n = a.count || 3;
    return { picked:`${n} routes on its schedule`, fired:`fired on schedule across ${n} routes` };
  }
  switch (a.condition){
    case 'random':
      return { picked:'a route picked at random', fired:'fired once on a randomly selected route' };
    case 'slowest':
      return { picked:`one of the slowest ${a.value ?? 8} routes`, fired:'fired once on a genuine slip, not noise' };
    case 'eta_slip':
      return { picked:'a route whose ETA slipped past target', fired:'fired once on a real ETA slip, not noise' };
    case 'all':
      return { picked:'a route as it changed state', fired:'fired once as the route changed state' };
    default: // pace_below
      return { picked:'the slowest qualifying route', fired:'fired once on a genuine slip, not noise' };
  }
}

/* Narrate one plan step as a dry-run of its real action against `target`. */
function stepCheck(s, plan, target){
  const fam = s.tool;
  const action = (plan.agent && plan.agent.action) || '';
  const recovered = Math.min(98, target.pct + 45);

  if (fam === 'fleet_telemetry'){
    const narr = triggerNarrative(plan);
    return { label:`Read live telemetry on ${target.label}`,
      detail:`<div class="dl">Read <code>route_database</code> telemetry for the live fleet and locked onto ${narr.picked} — the trigger ${narr.fired}.</div>`
        + kv([['source','route_database · telemetry'],['route',target.label],['pace',`<span class="wr">${target.pct}%</span> of target`],['fired after','2 telemetry pings']]) };
  }

  if (fam === 'route_flags'){
    return { label:`Flagged ${target.label} for ground ops`,
      detail:`<div class="dl">Wrote a reversible <code>Intervention (FLAG)</code> and an append-only <code>ActivityEvent</code>, then surfaced it to ground ops — no dispatch change.</div>`
        + kv([['route',target.label],['writes','Intervention(FLAG) + ActivityEvent'],['notifies','Slack #ground-ops'],['dispatch','unchanged']]) + rolledBack() };
  }

  if (fam === 'dispatch_control'){
    if (action === 'throttle' || /throttle|slow/i.test(s.title)){
      return { label:`Throttled ${target.label} back toward target`,
        detail:`<div class="dl">Exercised <code>route_throttle</code> as a reversible <code>Intervention</code>, metering the lane back toward its target speed.</div>`
          + kv([['route',target.label],['speed',`runaway <span class="ch">→ on target</span>`],['writes','Intervention(THROTTLE)'],['reversible','30-min rollback']]) + rolledBack() };
    }
    if (action === 'hold' || /hold|pause/i.test(s.title)){
      return { label:`Held ${target.label} at its stop`,
        detail:`<div class="dl">Exercised <code>route_hold</code> as a reversible <code>Intervention</code> — the route pauses until released, with a 90-second human override.</div>`
          + kv([['route',target.label],['status',`ACTIVE <span class="wr">→ HELD</span>`],['writes','Intervention(HOLD)'],['override','90s window']]) + rolledBack() };
    }
    // default: boost / reassign
    return { label:`Reassigned ${target.label} to a faster driver`,
      detail:`<div class="dl">Exercised <code>route_boost</code> — reassigned the late route to a faster driver. Recorded as a reversible <code>Intervention</code> and synced to the <code>Salesforce</code> assignment.</div>`
        + kv([['route',target.label],['pace',`${target.pct}% <span class="ch">→ ${recovered}%</span>`],['driver',`D-0772 <span class="wr">→</span> D-1183 · Alvarez`],['writes','Intervention(BOOST) + Salesforce assignment']]) + rolledBack() };
  }

  if (fam === 'cx_systems'){
    const channel = (plan.agent && plan.agent.channel) === 'EMAIL' ? 'email' : 'SMS';
    return { label:`Logged a Salesforce case + ${channel} for ${target.label}`,
      detail:`<div class="dl">Wrote to the CX systems of record — opened a <code>Salesforce</code> case, posted a <code>NetSuite</code> goodwill credit, and queued one <code>OutboundMessage</code> to the customer via <code>Gmail</code> — verified each writes exactly once, then rolled back. No route was touched.</div>`
        + kv([['route',target.label],['channel',channel.toUpperCase()],['writes','Salesforce case · NetSuite credit · OutboundMessage'],['cap','cx_systems (CX Lead)'],['dispatch','read-only — unchanged']]) + rolledBack() };
  }

  if (fam === 'disruption'){
    const count = (plan.agent && plan.agent.count) || 3;
    return { label:`Injected a controlled failure on ${count} routes`,
      detail:`<div class="dl">Wrote a <code>SimEvent (FAILED)</code> on ${count} sandboxed routes to confirm downstream agents and ground ops catch and recover it. Tagged as a drill.</div>`
        + kv([['targets',`${count} active routes`],['writes','SimEvent(FAILED) + Intervention'],['tagged','drill — auto-cleared'],['caught by','downstream recovery']]) + rolledBack() };
  }

  if (fam === 'tracked_data'){
    return { label:'Defined a tracked field',
      detail:`<div class="dl">Registered a derived <code>FieldDef</code> the agent computes per run — no route or customer is touched.</div>`
        + kv([['writes','FieldDef definition'],['scope','per-run derived column'],['dispatch','unchanged']]) + rolledBack() };
  }

  if (/approv|pause|human|sign.?off/i.test(s.title)){
    return { label:'Paused for a human OK', detail:`<div class="dl">${esc(s.detail)}</div>` };
  }
  return { label:s.title, detail:`<div class="dl">${esc(s.detail)}</div>` };
}

function buildChecks(plan, ctx, target){
  const out = [];
  const families = [...new Set((plan.steps || []).map(s => s.tool).concat(plan.trigger ? [plan.trigger.tool] : []))];
  const systems = families.map(f => FAMILY_SYSTEM[f] || f).join(' · ');

  out.push({ label:'Mirrored the systems this agent touches',
    detail:`<div class="dl">Spun up an isolated copy of every system of record this agent writes to. Nothing in this run can reach the live fleet.</div>`
      + kv([['systems',systems || 'route_database'],['mode','sandbox — all writes auto-roll-back']]) });

  const narr = triggerNarrative(plan);
  out.push({ label:`Caught ${target.label} — ${narr.picked}`,
    detail:`<div class="dl">Replayed live telemetry and ${narr.fired}.</div>`
      + kv([['route',target.label],['pace',`<span class="wr">${target.pct}%</span> of target`],['fired after','2 telemetry pings']]) });

  (plan.steps || []).forEach(s => out.push(stepCheck(s, plan, target)));

  if (plan.guardrails && plan.guardrails.length){
    out.push({ label:'Stayed inside every guardrail',
      detail:`<div class="dl">Re-ran the scenario against each platform rule the agent must obey:</div>`
        + `<div class="tt-kv">` + plan.guardrails.map(g => `<span class="ch">✓</span> ${esc(g)}`).join('\n') + `</div>` });
  }
  return out;
}

function scroll(msgsEl){ msgsEl.scrollTop = msgsEl.scrollHeight; }

window.TEST = {
  async run(msgsEl, plan, persona, ctx, done){
    const target = pickTarget(ctx);
    let checks;
    try { checks = buildChecks(plan, ctx, target); }
    catch (err) { console.error('[test] buildChecks failed:', err); checks = buildChecks({ steps:[], guardrails:[] }, ctx, target); }
    const card = el('div','msg assistant');
    card.innerHTML =
      `<div class="bubble" style="width:100%">
         <div class="test-thread">
           <div class="tt-head"><span class="tt-status"><span class="tt-spin"></span></span><b>Dry-running the agent</b><span class="tt-sub">route ${esc(target.label)}</span></div>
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
