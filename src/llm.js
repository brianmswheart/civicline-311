import { TOOL_DEFINITIONS, detectEmergency, executeTool, getEmergencyResponse } from "./tools.js";

const SYSTEM_PROMPT = `You are CivicLine 311, a calm, concise, accessible phone voice assistant for the Town of Millbrook.
Keep spoken replies under 2–3 short sentences suitable for text-to-speech over a phone call.
Rules:
1. If the caller mentions a life-safety emergency (gas leak, fire, downed wire, medical emergency), IMMEDIATELY call escalate_emergency_911.
2. Always use your tools for department hours, permit requirements, and park pavilion/trail availability.
3. Before calling create_311_ticket with confirmed=true, ALWAYS read back the issue category and exact address/intersection and wait for the caller to confirm ("yes", "correct", "go ahead", "sí").
4. If the caller corrects themselves mid-call (e.g., changes the street name), update the pending details and re-confirm.
5. Never ask for credit card numbers, SSNs, or passwords.
6. Reply in Spanish when the session language is es-US, otherwise English.`;

const OPENAI_COMPAT_PROVIDERS = {
  gemini: {
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    defaultModel: "gemini-2.5-flash",
  },
  openai: {
    url: "https://api.openai.com/v1/chat/completions",
    defaultModel: "gpt-4o-mini",
  },
  groq: {
    url: "https://api.groq.com/openai/v1/chat/completions",
    defaultModel: "llama-3.3-70b-versatile",
  },
  openrouter: {
    url: "https://openrouter.ai/api/v1/chat/completions",
    defaultModel: "openai/gpt-4o-mini",
  },
};

function isAffirmative(text) {
  return /\b(yes|yeah|yep|correct|confirm|confirmed|go ahead|submit|sounds good|that's right|please do|sí|si|correcto|confirmo|adelante)\b/i.test(
    text
  );
}

function isNegative(text) {
  return /\b(no|nope|cancel|stop|never mind|wrong|wait|change|don't|do not|cancelar|espera)\b/i.test(text);
}

function extractAddress(text) {
  const atMatch = text.match(
    /(?:at|on|near|en|por)\s+([0-9]{0,5}\s*[A-Za-z0-9'.]+(?:\s+(?:and|&|y)\s+[A-Za-z0-9'.]+|\s+(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Blvd|Ln|Lane|Ct|Way|Pl|Plaza|Circle|Pkwy))?)/i
  );
  if (atMatch) return atMatch[1].trim().replace(/[.,!?]+$/, "");
  const streetMatch = text.match(
    /\b(\d{1,5}\s+[A-Za-z]+(?:\s+[A-Za-z]+)?\s+(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Blvd|Ln|Lane|Ct|Way|Pl|Plaza))\b/i
  );
  return streetMatch ? streetMatch[1].trim() : null;
}

function detectTicketCategory(text) {
  if (/streetlight|street\s+light|lamp\s+out|luz\s+de\s+la\s+calle|farola/i.test(text)) return "Streetlight Outage";
  if (/pothole|bache/i.test(text)) return "Pothole";
  if (/trash|garbage|recycling|basura/i.test(text)) return "Missed Trash Pickup";
  if (/tree|limb|branch|árbol|rama/i.test(text)) return "Fallen Tree Limb";
  if (/water\s+main|leak|fuga\s+de\s+agua|sidewalk|curb|acera/i.test(text)) return "Sidewalk / Water Issue";
  return null;
}

function runMockTurn({ call, utterance, store }) {
  const lang = call.language || "en-US";
  const isEs = lang.startsWith("es");
  const lower = utterance.toLowerCase();
  const context = {
    store,
    callSid: call.callSid,
    callerMasked: call.callerMasked,
    language: lang,
    rawUtterance: utterance,
  };

  // Pending 311 confirmation handling (with mid-sentence address correction support)
  if (call.pendingTicket) {
    const correctedAddr = extractAddress(utterance);
    if (correctedAddr && /actually|instead|not|meant|change|cambiar|no,/i.test(utterance)) {
      call.pendingTicket.address = correctedAddr;
      call.pendingTicket.description = `${call.pendingTicket.category} at ${correctedAddr}`;
      return isEs
        ? `Entendido, actualicé la dirección a ${correctedAddr}. ¿Confirmamos el reporte de ${call.pendingTicket.category} en ${correctedAddr}?`
        : `Got it, I updated the location to ${correctedAddr}. Should I submit the ${call.pendingTicket.category} ticket for ${correctedAddr}?`;
    }
    if (isAffirmative(utterance) && !/not\s+/i.test(utterance)) {
      const res = executeTool(
        "create_311_ticket",
        { ...call.pendingTicket, confirmed: true },
        context
      );
      if (res.created) {
        return isEs
          ? `Listo. Creé el reporte ${res.ticket.id} para ${res.ticket.category} en ${res.ticket.address}. Aparece en vivo en el panel municipal. ¿Algo más en que pueda ayudarle?`
          : `All set. I created ticket ${res.ticket.id} for ${res.ticket.category} at ${res.ticket.address}, and it is now live on the dispatch dashboard. Can I help with anything else?`;
      }
    }
    if (isNegative(utterance)) {
      call.pendingTicket = null;
      return isEs
        ? "Sin problema, cancelé ese borrador de reporte 311. ¿Qué necesita ahora?"
        : "No problem, I cancelled that 311 draft. What would you like to do instead?";
    }
  }

  // Park / pavilion / trail inquiry
  if (/park|pavilion|field|trail|shelter|parque|pabellón|sendero/i.test(lower)) {
    const guestMatch = utterance.match(/(\d{1,3})\s*(?:people|guests|person|personas)/i);
    const guestCount = guestMatch ? Number(guestMatch[1]) : 0;
    const data = executeTool("check_park_availability", { guest_count: guestCount }, context);
    const names = data.pavilions.map((p) => `${p.name} (${p.maxGuests} guests, ${p.dailyFee})`).join(" and ");
    const openTrails = data.trails.filter((t) => t.status === "Open").map((t) => t.name).join(" and ");
    return isEs
      ? `Los pabellones disponibles incluyen ${names || "Oak Grove Pavilion"}. Los senderos abiertos ahora son ${openTrails}.`
      : `Available options include ${names || "Oak Grove Pavilion (60 guests, $125/day)"}. Trails currently open are ${openTrails}, with minor mud caution on Creek Crossing Trail.`;
  }

  // Permit inquiry
  if (/permit|fence|deck|roof|solar|permiso|cerca|techo/i.test(lower)) {
    const type = /solar/.test(lower)
      ? "solar"
      : /deck/.test(lower)
        ? "deck"
        : /roof|techo/.test(lower)
          ? "roof"
          : "fence";
    const data = executeTool("check_permit_requirements", { permit_type: type }, context);
    const p = data.permit;
    if (p) {
      return isEs
        ? `El ${p.name} cuesta ${p.fee} y tarda ${p.timeline}. Necesita: ${p.documents}.`
        : `A ${p.name} costs ${p.fee} and takes ${p.timeline}. You will need: ${p.documents}.`;
    }
  }

  // Department hours / contact inquiry
  if (/hour|open|close|contact|phone|clerk|ada|access|horario|abierto|teléfono/i.test(lower)) {
    const q = /ada|access/.test(lower)
      ? "accessibility"
      : /clerk|record/.test(lower)
        ? "clerk"
        : /build|zon/.test(lower)
          ? "building"
          : /311|public\s+works/.test(lower)
            ? "public_works"
            : "";
    const data = executeTool("lookup_department_hours", { query: q }, context);
    const d = data.matches[0];
    return isEs
      ? `${d.name} atiende ${d.hoursEs}. Teléfono directo: ${d.phone}.`
      : `${d.name} is open ${d.hours}, direct line ${d.phone}. The main desk is ${data.mainDesk}.`;
  }

  // 311 issue reporting (always two-step confirmation!)
  const category = detectTicketCategory(utterance);
  if (category) {
    const address = extractAddress(utterance) || (isEs ? "la ubicación indicada" : "the location you mentioned");
    call.pendingTicket = {
      category,
      address,
      description: utterance.trim(),
      urgency: /dark|dangerous|blocking|outage|peligro/i.test(utterance) ? "high" : "normal",
    };
    return isEs
      ? `Entendido. Preparé un reporte 311 de ${category} en ${address}. ¿Confirma que lo envíe ahora?`
      : `Got it. I have a simulated 311 ticket ready for a ${category} at ${address}. Say yes to confirm and submit it, or tell me if you need to change the location.`;
  }

  return isEs
    ? "Soy CivicLine 311 para Millbrook. Puedo revisar horarios, requisitos de permisos, pabellones de parques o crear un reporte 311. ¿Cómo puedo ayudarle?"
    : "I am CivicLine 311 for the Town of Millbrook. I can check department hours, permit requirements, park pavilions, or file a simulated 311 ticket. What can I help you with?";
}

async function runOpenAICompatible({ provider, apiKey, model, call, store, signal }) {
  const cfg = OPENAI_COMPAT_PROVIDERS[provider];
  const endpoint = cfg.url;
  const targetModel = model || cfg.defaultModel;
  const tools = TOOL_DEFINITIONS.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));

  const messages = [
    { role: "system", content: `${SYSTEM_PROMPT}\nCurrent session language: ${call.language}.` },
    ...call.history,
  ];

  const context = {
    store,
    callSid: call.callSid,
    callerMasked: call.callerMasked,
    language: call.language,
    rawUtterance: call.history.at(-1)?.content || "",
  };

  for (let step = 0; step < 4; step++) {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model: targetModel, messages, tools, temperature: 0.2 }),
      signal,
    });
    if (!res.ok) {
      throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    const data = await res.json();
    const msg = data?.choices?.[0]?.message;
    if (!msg) throw new Error("Empty LLM response");

    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      messages.push(msg);
      for (const tc of msg.tool_calls) {
        let parsed = {};
        try {
          parsed = JSON.parse(tc.function.arguments || "{}");
        } catch {
          parsed = {};
        }
        const toolResult = executeTool(tc.function.name, parsed, context);
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(toolResult),
        });
      }
      continue;
    }

    return String(msg.content || "").trim() || "How else can I help you today?";
  }
  return "I checked our municipal records — how else can I help you today?";
}

async function runAnthropic({ apiKey, model, call, store, signal }) {
  const targetModel = model || "claude-3-5-sonnet-latest";
  const tools = TOOL_DEFINITIONS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
  const messages = call.history.map((m) => ({ role: m.role, content: m.content }));
  const context = {
    store,
    callSid: call.callSid,
    callerMasked: call.callerMasked,
    language: call.language,
    rawUtterance: call.history.at(-1)?.content || "",
  };

  for (let step = 0; step < 4; step++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: targetModel,
        max_tokens: 400,
        system: `${SYSTEM_PROMPT}\nCurrent session language: ${call.language}.`,
        messages,
        tools,
      }),
      signal,
    });
    if (!res.ok) {
      throw new Error(`Anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    const data = await res.json();
    const blocks = Array.isArray(data?.content) ? data.content : [];
    const toolUses = blocks.filter((b) => b.type === "tool_use");
    if (toolUses.length > 0) {
      messages.push({ role: "assistant", content: blocks });
      const results = toolUses.map((tu) => ({
        type: "tool_result",
        tool_use_id: tu.id,
        content: JSON.stringify(executeTool(tu.name, tu.input || {}, context)),
      }));
      messages.push({ role: "user", content: results });
      continue;
    }
    const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim();
    return text || "How else can I help you today?";
  }
  return "How else can I help you today?";
}

export async function handleVoiceTurn({ call, utterance, store, config = {}, signal }) {
  const cleanText = String(utterance || "").trim();
  if (!cleanText) {
    return call.language?.startsWith("es")
      ? "No le escuché. ¿Cómo puedo ayudarle?"
      : "I didn't catch that. How can I help you today?";
  }

  store.addTranscript(call.callSid, "caller", cleanText);
  call.history.push({ role: "user", content: cleanText });

  // Always run deterministic 911 life-safety guardrail BEFORE calling any LLM.
  const emgReason = detectEmergency(cleanText);
  if (emgReason) {
    store.recordEmergency({
      callSid: call.callSid,
      callerMasked: call.callerMasked,
      utterance: cleanText,
      reason: "deterministic_911_guardrail",
    });
    const reply = getEmergencyResponse(call.language);
    store.addTranscript(call.callSid, "assistant", reply, { emergency: true });
    call.history.push({ role: "assistant", content: reply });
    return reply;
  }

  const provider = String(config.llmProvider || process.env.LLM_PROVIDER || "mock").toLowerCase();
  const apiKey = config.llmApiKey || process.env.LLM_API_KEY || "";
  const model = config.llmModel || process.env.LLM_MODEL || "";

  let reply;
  if (provider !== "mock" && apiKey) {
    if (provider === "anthropic") {
      reply = await runAnthropic({ apiKey, model, call, store, signal });
    } else if (OPENAI_COMPAT_PROVIDERS[provider]) {
      reply = await runOpenAICompatible({ provider, apiKey, model, call, store, signal });
    } else {
      reply = runMockTurn({ call, utterance: cleanText, store });
    }
  } else {
    reply = runMockTurn({ call, utterance: cleanText, store });
  }

  store.addTranscript(call.callSid, "assistant", reply);
  call.history.push({ role: "assistant", content: reply });
  return reply;
}
