/* ============================================================
   Agent Builder · data + LLM layer
   Personas, tools (icons), permission model, plan drafting.
   ============================================================ */
(function () {

/* ---------------- TOOL ICONS (inline SVG) ---------------- */
const ICONS = {
  route_database: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="12" cy="5.4" rx="7.2" ry="3" fill="#7E6FB0"/>
    <path d="M4.8 5.4v5.2c0 1.66 3.22 3 7.2 3s7.2-1.34 7.2-3V5.4" stroke="#5A4A8C" stroke-width="1.6"/>
    <path d="M4.8 10.6v5.2c0 1.66 3.22 3 7.2 3s7.2-1.34 7.2-3v-5.2" stroke="#5A4A8C" stroke-width="1.6"/>
    <ellipse cx="12" cy="5.4" rx="7.2" ry="3" stroke="#5A4A8C" stroke-width="1.6"/></svg>`,
  salesforce: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M10.1 7.3a3.1 3.1 0 0 1 5.3.5 3.6 3.6 0 0 1 1.5-.32 3.65 3.65 0 0 1 .35 7.28c-.18.02-.36.03-.55.03H7.2A3.7 3.7 0 0 1 6 7.7a3.1 3.1 0 0 1 4.1-.4Z" fill="#1798C1"/>
    <path d="M10.1 7.3a3.1 3.1 0 0 1 5.3.5 3.6 3.6 0 0 1 1.5-.32 3.65 3.65 0 0 1 .35 7.28c-.18.02-.36.03-.55.03H7.2A3.7 3.7 0 0 1 6 7.7" stroke="#fff" stroke-width=".6" opacity=".5"/></svg>`,
  slack: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M6.2 14.2a1.7 1.7 0 1 1-1.7-1.7h1.7v1.7Z" fill="#E01E5A"/><path d="M7.1 14.2a1.7 1.7 0 0 1 3.4 0v4.3a1.7 1.7 0 1 1-3.4 0v-4.3Z" fill="#E01E5A"/>
    <path d="M9.8 6.2a1.7 1.7 0 1 1 1.7-1.7v1.7H9.8Z" fill="#36C5F0"/><path d="M9.8 7.1a1.7 1.7 0 0 1 0 3.4H5.5a1.7 1.7 0 1 1 0-3.4h4.3Z" fill="#36C5F0"/>
    <path d="M17.8 9.8a1.7 1.7 0 1 1 1.7 1.7h-1.7V9.8Z" fill="#2EB67D"/><path d="M16.9 9.8a1.7 1.7 0 0 1-3.4 0V5.5a1.7 1.7 0 1 1 3.4 0v4.3Z" fill="#2EB67D"/>
    <path d="M14.2 17.8a1.7 1.7 0 1 1-1.7 1.7v-1.7h1.7Z" fill="#ECB22E"/><path d="M14.2 16.9a1.7 1.7 0 0 1 0-3.4h4.3a1.7 1.7 0 1 1 0 3.4h-4.3Z" fill="#ECB22E"/></svg>`,
  bolt: `<svg viewBox="0 0 24 24" fill="none"><path d="M13 2 4.5 13.2h6.2L10 22l8.5-11.2h-6.2L13 2Z" fill="currentColor"/></svg>`,
  eye: `<svg viewBox="0 0 24 24" fill="none"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="2.8" stroke="currentColor" stroke-width="1.7"/></svg>`,
  pen: `<svg viewBox="0 0 24 24" fill="none"><path d="M4 20l1-4L16 5l3 3L8 19l-4 1Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M14 7l3 3" stroke="currentColor" stroke-width="1.7"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none"><path d="M5 12.5 10 17 19 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  x: `<svg viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" fill="none"><rect x="5" y="10.5" width="14" height="9.5" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" stroke="currentColor" stroke-width="1.7"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" fill="none"><path d="M12 3 5 6v5.5c0 4.3 3 7.8 7 9.5 4-1.7 7-5.2 7-9.5V6l-7-3Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M9 12l2 2 4-4.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  netsuite: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="3.5" y="4" width="17" height="16" rx="2" fill="#3A6FB0"/>
    <path d="M7 16V8l5 5V8m0 8 5-5v5" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  email: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="3" y="5.5" width="18" height="13" rx="2" fill="#C2553B"/>
    <path d="M4.5 7.5 12 13l7.5-5.5" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};

/* ---------------- TOOLS ---------------- */
const TOOLS = {
  route_database: { id:'route_database', label:'route_database', desc:'Internal route + driver telemetry store', icon:ICONS.route_database },
  salesforce:     { id:'salesforce',     label:'salesforce',     desc:'System of record · assignments & driver status', icon:ICONS.salesforce },
  slack:          { id:'slack',          label:'slack',          desc:'#ground-ops operations channel', icon:ICONS.slack },
  netsuite:       { id:'netsuite',       label:'netsuite',       desc:'Finance system · cost centers & route P&L', icon:ICONS.netsuite },
  email:          { id:'email',          label:'email',          desc:'Customer notifications · transactional mail', icon:ICONS.email },
};

/* ---------------- PERSONAS + permission scopes ---------------- */
/* scopes: which {tool: [access...]} this role may automate without escalation */
const PERSONAS = [
  {
    id:'cx', name:'Theo', role:'CX Lead', initials:'T', color:'#C2553B',
    scope:'Customer experience · read-only into ops systems',
    scopes:{ route_database:['read'], salesforce:['read'], slack:['read','write'], netsuite:['read'], email:['read','write'] },
  },
  {
    id:'ops', name:'Mara', role:'Ops Manager', initials:'M', color:'#2E7D58',
    scope:'Ground operations · full write to assignments',
    scopes:{ route_database:['read','write'], salesforce:['read','write'], slack:['read','write'], netsuite:['read'], email:['read','write'] },
  },
  {
    id:'planner', name:'Iris', role:'Transport Planner', initials:'I', color:'#2C6E8F',
    scope:'Network planning · owns route assignments',
    scopes:{ route_database:['read'], salesforce:['read','write'], slack:['read','write'], netsuite:['read','write'], email:['read'] },
  },
];
const PBY = Object.fromEntries(PERSONAS.map(p => [p.id, p]));

/* session grants from a Platform admin: keys like "cx:salesforce" */
const GRANTS = new Set();
function grant(personaId, toolId){ GRANTS.add(`${personaId}:${toolId}`); }
function isGranted(personaId, toolId){ return GRANTS.has(`${personaId}:${toolId}`); }

/* Permission resolution for a (persona, tool, access) ------------- */
function resolvePerm(personaId, toolId, access) {
  const p = PBY[personaId];
  const allowed = (p.scopes[toolId] || []).includes(access);
  if (access === 'read') {
    return { state:'ok', label:'Allowed', reason:`${p.role} has read access to ${toolId}.` };
  }
  if (allowed) {
    return { state:'ok', label:'Allowed', reason:`${p.role} is cleared to write to ${toolId} — granted by your platform role.` };
  }
  if (isGranted(personaId, toolId)) {
    return { state:'ok', label:'Approved', reason:`Write to ${toolId} was granted to ${p.name} by a Platform admin for this agent.` };
  }
  // write, not in scope -> needs approval
  return {
    state:'bad', label:'Needs approval',
    reason:`${p.role} can read ${toolId} but isn't cleared to write to it. A Platform admin must grant this scope before the agent can go live.`,
  };
}

/* ---------------- FALLBACK PLAN (anchor use case) ---------------- */
/* Used when window.llm is unavailable, and as the deterministic
   demo spine. Reassign a late route to a faster driver. */
function fallbackPlan() {
  return {
    name: 'Late-Route Recovery',
    summary: 'When a route falls behind its committed ETA, find a faster nearby driver, reassign the route, mark the driver expedited, and tell ground ops — automatically.',
    trigger: {
      text: 'A live route\u2019s projected ETA slips more than 20 minutes past its committed delivery window, and the delay has held for 2 consecutive telemetry pings (≈4 min).',
      tool: 'route_database', access: 'read',
    },
    steps: [
      { title:'Read the late route and rank recovery drivers',
        detail:'Pull the affected route, its remaining stops, and on-shift drivers within 6 miles. Rank candidates by projected recovery time and current load.',
        tool:'route_database', access:'read' },
      { title:'Reassign the route to the best-fit driver',
        detail:'Write the new assignment to the route\u2019s record so dispatch, the driver app, and customer ETAs all update from one source of truth.',
        tool:'salesforce', access:'write' },
      { title:'Update the new driver\u2019s status to EXPEDITED',
        detail:'Flip the driver\u2019s status field so routing, pay, and the live map reflect that they\u2019re on a recovery run.',
        tool:'salesforce', access:'write' },
      { title:'Notify ground ops in #ground-ops',
        detail:'Post a structured handoff — old driver, new driver, route, recovered ETA — so a human can see and override within a 90-second window.',
        tool:'slack', access:'write' },
    ],
    guardrails: [
      'Never reassigns more than 3 routes from the same driver in one hour without a human in the loop.',
      'Only reassigns to drivers whose shift has ≥45 minutes remaining.',
      'Every write is logged with a reversible undo token; ground ops can roll back any action for 30 minutes.',
    ],
    wontdo: [
      'Won\u2019t contact customers directly or change delivery promises.',
      'Won\u2019t move a route across depots or onto an off-shift driver.',
    ],
  };
}

/* keyword-aware fallback redraft: applies the gist of comments */
function fallbackRedraft(plan, comments) {
  const next = JSON.parse(JSON.stringify(plan));
  const all = comments.map(c => (c.note || '').toLowerCase()).join(' ');
  if (/\b(15|fifteen)\b/.test(all)) {
    next.trigger.text = next.trigger.text.replace(/20 minutes/, '15 minutes');
  }
  if (/(approval|human|review|confirm|sign.?off)/.test(all)) {
    if (!next.steps.some(s => /approval/i.test(s.title))) {
      next.steps.splice(1, 0, {
        title:'Pause for ground-ops approval', 
        detail:'Hold the reassignment and request a one-tap approval from the on-call ops lead before any write. Auto-expires to "no action" after 5 minutes.',
        tool:'slack', access:'write',
      });
    }
  }
  if (/(text|sms|notify driver|message the driver|call the driver)/.test(all)) {
    next.steps.push({
      title:'Notify the affected drivers',
      detail:'Send both the old and new driver a short status note so the handoff isn\u2019t a surprise.',
      tool:'slack', access:'write',
    });
  }
  if (/(45|forty.?five|shift)/.test(all)) {
    // tighten guardrail already present — nudge wording
    next.guardrails[1] = 'Only reassigns to drivers whose shift has ≥60 minutes remaining.';
  }
  next._redrafted = true;
  return next;
}

/* ---------------- LLM CALLS ---------------- */
const SYS_CONTEXT = `You design automation plans for a logistics fleet operator. A non-engineer is building an action-taking agent that writes into systems of record. Available tools and access levels:
- route_database (read): internal route + driver telemetry.
- salesforce (write/read): system of record for route assignments and driver status.
- slack (write/read): the #ground-ops channel.
- netsuite (write/read): finance system for cost centers and route P&L.
- email (write/read): transactional customer notifications.
Keep it grounded, safe, and concrete. Prefer the fewest steps that do the job.`;

const SCHEMA = `Return MINIFIED JSON ONLY, no prose, exactly this shape:
{"name":"<3-4 word agent name>","summary":"<1 sentence, plain language>","trigger":{"text":"<when it fires; concrete thresholds>","tool":"route_database","access":"read"},"steps":[{"title":"<imperative, <8 words>","detail":"<1-2 sentences, plain language>","tool":"route_database|salesforce|slack|netsuite|email","access":"read|write"}],"guardrails":["<short rule>"],"wontdo":["<short boundary>"]}
Rules: 3-5 steps max. Use only the listed tools. "write" only for salesforce/slack/netsuite/email. 2-3 guardrails, 2 wontdo items. No markdown, no backticks.`;

async function draftPlan(seedText) {
  if (window.llm && window.llm.complete) {
    try {
      const out = await Promise.race([
        window.llm.complete({ messages: [{ role:'user', content:
          `${SYS_CONTEXT}\n\nThe builder wrote:\n"${seedText}"\n\n${SCHEMA}` }] }),
        new Promise((_, r) => setTimeout(() => r(new Error('t')), 16000)),
      ]);
      const j = extractJSON(out);
      if (j && j.steps && j.steps.length) return normalize(j);
    } catch (e) { /* fall through */ }
  }
  return fallbackPlan();
}

async function redraftPlan(plan, comments) {
  if (window.llm && window.llm.complete) {
    try {
      const slim = { name:plan.name, summary:plan.summary, trigger:plan.trigger,
        steps:plan.steps.map(s => ({ title:s.title, detail:s.detail, tool:s.tool, access:s.access })),
        guardrails:plan.guardrails, wontdo:plan.wontdo };
      const fb = comments.map((c,i) => `${i+1}. On "${c.quote}": ${c.note}`).join('\n');
      const out = await Promise.race([
        window.llm.complete({ messages: [{ role:'user', content:
          `${SYS_CONTEXT}\n\nHere is the current plan as JSON:\n${JSON.stringify(slim)}\n\nThe builder left this feedback on specific passages:\n${fb}\n\nRevise the plan to address every comment. Keep what wasn't mentioned. ${SCHEMA}` }] }),
        new Promise((_, r) => setTimeout(() => r(new Error('t')), 16000)),
      ]);
      const j = extractJSON(out);
      if (j && j.steps && j.steps.length) { const n = normalize(j); n._redrafted = true; return n; }
    } catch (e) { /* fall through */ }
  }
  return fallbackRedraft(plan, comments);
}

function normalize(j) {
  const ok = id => TOOLS[id] ? id : 'route_database';
  j.trigger = j.trigger || { text:'', tool:'route_database', access:'read' };
  j.trigger.tool = ok(j.trigger.tool); j.trigger.access = j.trigger.access === 'write' ? 'write' : 'read';
  j.steps = (j.steps || []).slice(0, 5).map(s => ({
    title:String(s.title||'Step'), detail:String(s.detail||''),
    tool:ok(s.tool), access: (s.access === 'write' && s.tool !== 'route_database') ? 'write' : 'read',
  }));
  j.guardrails = (j.guardrails || []).slice(0, 4).map(String);
  j.wontdo = (j.wontdo || []).slice(0, 3).map(String);
  j.name = String(j.name || 'New Agent'); j.summary = String(j.summary || '');
  return j;
}

function extractJSON(s) {
  if (!s) return null;
  try { return JSON.parse(s); } catch (e) {}
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b+1)); } catch (e) {} }
  return null;
}

/* compute the per-tool roll-up for a plan + persona */
function planTools(plan, personaId) {
  const seen = new Map();
  const add = (tool, access) => {
    const cur = seen.get(tool);
    // write dominates read for display
    if (!cur || (access === 'write' && cur.access === 'read')) {
      seen.set(tool, { tool, access, perm: resolvePerm(personaId, tool, access) });
    }
  };
  add(plan.trigger.tool, plan.trigger.access);
  plan.steps.forEach(s => add(s.tool, s.access));
  return [...seen.values()];
}

window.BD = {
  ICONS, TOOLS, PERSONAS, PBY, resolvePerm, grant, isGranted,
  draftPlan, redraftPlan, fallbackPlan, planTools,
};
})();
