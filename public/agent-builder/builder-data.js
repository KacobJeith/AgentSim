/* ============================================================
   Agent Builder · data + LLM layer
   Real sim tool families, capability-based permissions, and the
   dual-mode (ask | plan) conversation that backs the builder.
   Grounded server-side via /api/builder/plan + /api/builder/context.
   ============================================================ */
(function () {

/* ---------------- TOOL ICONS (inline SVG) ---------------- */
const ICONS = {
  telemetry: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="12" cy="5.4" rx="7.2" ry="3" fill="#7E6FB0"/>
    <path d="M4.8 5.4v5.2c0 1.66 3.22 3 7.2 3s7.2-1.34 7.2-3V5.4" stroke="#5A4A8C" stroke-width="1.6"/>
    <path d="M4.8 10.6v5.2c0 1.66 3.22 3 7.2 3s7.2-1.34 7.2-3v-5.2" stroke="#5A4A8C" stroke-width="1.6"/>
    <ellipse cx="12" cy="5.4" rx="7.2" ry="3" stroke="#5A4A8C" stroke-width="1.6"/></svg>`,
  bolt: `<svg viewBox="0 0 24 24" fill="none"><path d="M13 2 4.5 13.2h6.2L10 22l8.5-11.2h-6.2L13 2Z" fill="currentColor"/></svg>`,
  eye: `<svg viewBox="0 0 24 24" fill="none"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="2.8" stroke="currentColor" stroke-width="1.7"/></svg>`,
  pen: `<svg viewBox="0 0 24 24" fill="none"><path d="M4 20l1-4L16 5l3 3L8 19l-4 1Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M14 7l3 3" stroke="currentColor" stroke-width="1.7"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none"><path d="M5 12.5 10 17 19 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  x: `<svg viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" fill="none"><rect x="5" y="10.5" width="14" height="9.5" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" stroke="currentColor" stroke-width="1.7"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" fill="none"><path d="M12 3 5 6v5.5c0 4.3 3 7.8 7 9.5 4-1.7 7-5.2 7-9.5V6l-7-3Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M9 12l2 2 4-4.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  flag: `<svg viewBox="0 0 24 24" fill="none"><path d="M6 21V4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M6 4.5h10.5l-2 3.5 2 3.5H6" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>`,
  comms: `<svg viewBox="0 0 24 24" fill="none"><path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H9l-4 3.5V6a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M8.5 10h7M8.5 12.8h4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  inject: `<svg viewBox="0 0 24 24" fill="none"><path d="M12 3.5 21 19H3L12 3.5Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M12 10v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="16.6" r="1" fill="currentColor"/></svg>`,
  data: `<svg viewBox="0 0 24 24" fill="none"><rect x="4" y="4" width="16" height="16" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M8 9h8M8 12.5h8M8 16h5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
};

/* ---------------- TOOL FAMILIES (the real sim action surface) ----------------
   Each family maps to a runtime capability (mirrors lib/auth/context.ts). The
   `read` family (fleet_telemetry) is always allowed; the rest are "writes" that
   require the persona's role to hold the matching capability. */
const TOOLS = {
  fleet_telemetry: { id:'fleet_telemetry', label:'fleet_telemetry', cap:'read',        desc:'Live route + run telemetry — counts, pace, ETA, metrics', icon:ICONS.telemetry },
  route_flags:     { id:'route_flags',     label:'route_flags',     cap:'flag',        desc:'Flag or warn a route so ground ops sees it (no dispatch change)', icon:ICONS.flag },
  dispatch_control:{ id:'dispatch_control',label:'dispatch_control',cap:'route_write', desc:'Change a route in flight — boost, throttle, set speed, hold, release, cancel', icon:ICONS.bolt },
  cx_systems:      { id:'cx_systems',      label:'cx_systems',      cap:'cx_systems',  desc:'Write to CX systems of record — Salesforce cases, NetSuite credits, Gmail to the customer', icon:ICONS.comms },
  disruption:      { id:'disruption',      label:'disruption',      cap:'inject',      desc:'Inject a delivery failure or road blockage to stress-test the fleet', icon:ICONS.inject },
  tracked_data:    { id:'tracked_data',    label:'tracked_data',    cap:'data_define', desc:'Define derived fields to track per run (e.g. projected vs estimated delivery)', icon:ICONS.data },
};
function familyAccess(id){ return (TOOLS[id] && TOOLS[id].cap === 'read') ? 'read' : 'write'; }

/* ---------------- PERSONAS + capabilities ----------------
   `caps`: the runtime capabilities this role holds (mirrors ROLE_CAPS). */
const PERSONAS = [
  {
    id:'cx', name:'Theo', role:'CX Lead', initials:'T', color:'#C2553B',
    scope:'Customer experience · writes to Salesforce, NetSuite & Gmail · read-only on routes',
    caps:['read','cx_systems'],
  },
  {
    id:'ops', name:'Mara', role:'Ops Manager', initials:'M', color:'#2E7D58',
    scope:'Ground operations · full dispatch control + tracked data',
    caps:['read','flag','route_write','data_define','agent_admin'],
  },
  {
    id:'planner', name:'Iris', role:'Transport Planner', initials:'I', color:'#2C6E8F',
    scope:'Network planning · dispatch control + tracked data',
    caps:['read','flag','route_write','data_define'],
  },
];
const PBY = Object.fromEntries(PERSONAS.map(p => [p.id, p]));
const CAP_LABEL = { read:'read telemetry', flag:'flag routes', route_write:'dispatch control', cx_systems:'CX systems (Salesforce · NetSuite · Gmail)', data_define:'tracked data', inject:'disruption', agent_admin:'agent admin' };

/* session grants from a Platform admin: keys like "cx:dispatch_control" */
const GRANTS = new Set();
function grant(personaId, toolId){ GRANTS.add(`${personaId}:${toolId}`); }
function isGranted(personaId, toolId){ return GRANTS.has(`${personaId}:${toolId}`); }

/* Permission resolution for a (persona, family) — capability semantics. The
   `access` arg is advisory only; the family's capability decides. */
function resolvePerm(personaId, toolId) {
  const p = PBY[personaId];
  const fam = TOOLS[toolId] || TOOLS.fleet_telemetry;
  if (fam.cap === 'read') {
    return { state:'ok', label:'Allowed', reason:`${p.role} always has read access to ${fam.label}.` };
  }
  if (p.caps.includes(fam.cap)) {
    return { state:'ok', label:'Allowed', reason:`${p.role} holds the ${CAP_LABEL[fam.cap]} capability — cleared for ${fam.label}.` };
  }
  if (isGranted(personaId, toolId)) {
    return { state:'ok', label:'Approved', reason:`${CAP_LABEL[fam.cap]} on ${fam.label} was granted to ${p.name} by a Platform admin for this agent.` };
  }
  return {
    state:'bad', label:'Needs approval',
    reason:`${p.role} isn't cleared for ${CAP_LABEL[fam.cap]} (${fam.label}). A Platform admin must grant it before the agent can go live.`,
  };
}

/* ---------------- LLM CONVERSATION (genuinely model-driven) ----------------
   converse(history, personaId) → { mode:'ask'|'plan'|'error', reply, plan? }.
   Posts the full chat history to the Gemini-backed endpoint and parses the
   dual-mode JSON. There is deliberately NO scripted/templated fallback: if the
   model is unreachable or returns nothing usable we return mode:'error' so the
   caller can keep the current plan intact instead of clobbering it with a canned
   one. Every plan the user sees comes from the model reasoning about THIS
   conversation. */
async function converse(history, personaId) {
  if (!(window.llm && window.llm.complete)) {
    return { mode:'error', reply:'I can\u2019t reach the planning model right now \u2014 your current plan is untouched. Please try again in a moment.' };
  }
  try {
    const out = await Promise.race([
      window.llm.complete({ messages: history, personaId }),
      new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 30000)),
    ]);
    const j = extractJSON(out);
    if (j && (j.mode || j.reply || j.plan)) {
      const mode = j.mode === 'plan' || (j.plan && j.plan.steps && j.plan.steps.length) ? 'plan' : 'ask';
      if (mode === 'plan') return { mode:'plan', reply:String(j.reply || 'Here\u2019s the updated plan.'), plan:normalize(j.plan || j) };
      return { mode:'ask', reply:String(j.reply || 'Tell me a bit more about what you\u2019d like the agent to do.') };
    }
  } catch (e) { /* fall through to an honest error */ }
  return { mode:'error', reply:'I had trouble drafting that just now \u2014 your current plan is untouched. Try sending that again.' };
}

/* ---------------- normalization ---------------- */
const ACTIONS = ['flag','warn','boost','throttle','set_speed','hold','release','cancel','blockage','inject_failure','notify'];
function normalize(j) {
  j = j || {};
  const okTool = id => TOOLS[id] ? id : 'fleet_telemetry';
  j.name = String(j.name || 'New Agent');
  j.summary = String(j.summary || '');

  // machine block (trust LLM intent; clamp to known shapes)
  const a = j.agent || {};
  j.agent = {
    triggerType: ['MONITOR','EVENT','SCHEDULE'].includes(a.triggerType) ? a.triggerType : 'MONITOR',
    action: ACTIONS.includes(a.action) ? a.action : undefined,
    condition: a.condition, value: typeof a.value === 'number' ? a.value : undefined,
    onEvent: ['FAILED','LATE','BLOCKED'].includes(a.onEvent) ? a.onEvent : undefined,
    everyMs: typeof a.everyMs === 'number' ? a.everyMs : undefined,
    count: typeof a.count === 'number' ? a.count : undefined,
    factor: typeof a.factor === 'number' ? a.factor : undefined,
    channel: ['SMS','EMAIL'].includes(a.channel) ? a.channel : undefined,
  };

  j.trigger = j.trigger || { text:'', tool:'fleet_telemetry', access:'read' };
  j.trigger.tool = okTool(j.trigger.tool);
  j.trigger.access = familyAccess(j.trigger.tool);
  j.trigger.text = String(j.trigger.text || '');

  j.steps = (j.steps || []).slice(0, 5).map(s => {
    const tool = okTool(s.tool);
    return { title:String(s.title || 'Step'), detail:String(s.detail || ''), tool, access:familyAccess(tool) };
  });
  if (!j.steps.length) j.steps = [{ title:'Read live telemetry', detail:'Read the live fleet state.', tool:'fleet_telemetry', access:'read' }];

  j.guardrails = (j.guardrails || []).slice(0, 4).map(String);
  j.wontdo = (j.wontdo || []).slice(0, 3).map(String);
  return j;
}

function extractJSON(s) {
  if (!s) return null;
  try { return JSON.parse(s); } catch (e) {}
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch (e) {} }
  return null;
}

/* compute the per-family roll-up for a plan + persona (access from the family) */
function planTools(plan, personaId) {
  const seen = new Map();
  const add = (tool) => { if (!seen.has(tool)) seen.set(tool, { tool, access:familyAccess(tool), perm:resolvePerm(personaId, tool) }); };
  if (plan.trigger) add(plan.trigger.tool);
  (plan.steps || []).forEach(s => add(s.tool));
  return [...seen.values()];
}

window.BD = {
  ICONS, TOOLS, PERSONAS, PBY, familyAccess, resolvePerm, grant, isGranted,
  converse, planTools, normalize, extractJSON,
};
})();
