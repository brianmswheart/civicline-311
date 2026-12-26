import { MUNICIPAL_DATA } from "./civic-data.js";

const EMERGENCY_PATTERNS = [
  /\bgas\s+leak\b/i,
  /\bsmell(?:s|ing)?\s+(?:natural\s+)?gas\b/i,
  /\bfuga\s+de\s+gas\b/i,
  /\b(?:house|building|car|structure)\s+(?:is\s+on\s+)?fire\b/i,
  /\bthere(?:'s| is)\s+a\s+fire\b/i,
  /\bon\s+fire\b/i,
  /\bincendi(?:o|ando)\b/i,
  /\bdowned\s+(?:power\s+)?(?:line|wire)\b/i,
  /\blive\s+wire\b/i,
  /\bheart\s+attack\b/i,
  /\bchest\s+pain\b/i,
  /\bunconscious\b/i,
  /\bnot\s+breathing\b/i,
  /\bstroke\b/i,
  /\bflooding\s+inside\b/i,
  /\bactive\s+shooter\b/i,
  /\bemergency\s+911\b/i,
];

export function detectEmergency(text) {
  if (!text || typeof text !== "string") return null;
  for (const re of EMERGENCY_PATTERNS) {
    if (re.test(text)) return re.source;
  }
  return null;
}

export function getEmergencyResponse(language = "en-US") {
  if (language.startsWith("es")) {
    return "Esto suena como una emergencia. Por favor cuelgue y llame al 911 de inmediato. Si huele a gas, salga del edificio ahora y no use interruptores eléctricos. He marcado esta llamada en el panel municipal como alerta de seguridad.";
  }
  return "That sounds like an emergency. Please hang up and dial 911 immediately. If you smell gas or see a downed power line, move away to a safe distance right away. I have flagged this alert on the municipal dispatch dashboard.";
}

export const TOOL_DEFINITIONS = [
  {
    name: "lookup_department_hours",
    description: "Look up Town of Millbrook municipal department hours, phone numbers, and services.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Department or service name (e.g. clerk, building, 311, accessibility, parks)." },
      },
      required: ["query"],
    },
  },
  {
    name: "check_permit_requirements",
    description: "Check permit fees, review timelines, and required documents (fence, deck, roof, solar).",
    parameters: {
      type: "object",
      properties: {
        permit_type: { type: "string", description: "Permit type: fence, deck, roof, or solar." },
      },
      required: ["permit_type"],
    },
  },
  {
    name: "check_park_availability",
    description: "Check park pavilion capacity, daily rental fees, ADA amenities, and current trail status.",
    parameters: {
      type: "object",
      properties: {
        guest_count: { type: "number", description: "Optional minimum guest count needed." },
        facility: { type: "string", description: "Optional facility name." },
      },
    },
  },
  {
    name: "create_311_ticket",
    description: "Create a simulated 311 municipal service request ONLY after the caller explicitly confirms the category, location, and details.",
    parameters: {
      type: "object",
      properties: {
        category: { type: "string", description: "Issue category (e.g. Streetlight Outage, Pothole, Trash Pickup, Fallen Limb)." },
        address: { type: "string", description: "Street address or nearest intersection." },
        description: { type: "string", description: "Short summary of the issue." },
        urgency: { type: "string", enum: ["normal", "high"], description: "Urgency level." },
        confirmed: { type: "boolean", description: "Must be true ONLY after caller confirmed the read-back." },
      },
      required: ["category", "address", "confirmed"],
    },
  },
  {
    name: "escalate_emergency_911",
    description: "Immediately flag a life-safety emergency and instruct the caller to hang up and call 911.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Short safety reason." },
      },
      required: ["reason"],
    },
  },
];

export function executeTool(name, args = {}, context = {}) {
  const { store, callSid = null, callerMasked = "Sim", language = "en-US", rawUtterance = "" } = context;

  let result;
  switch (name) {
    case "lookup_department_hours": {
      const q = String(args.query || "").toLowerCase();
      const matches = MUNICIPAL_DATA.departments.filter(
        (d) =>
          !q ||
          d.id.includes(q) ||
          d.name.toLowerCase().includes(q) ||
          d.services.toLowerCase().includes(q)
      );
      result = {
        town: MUNICIPAL_DATA.town,
        mainDesk: MUNICIPAL_DATA.mainDesk,
        matches: matches.length ? matches : MUNICIPAL_DATA.departments,
      };
      break;
    }
    case "check_permit_requirements": {
      const p = String(args.permit_type || "").toLowerCase();
      const match =
        MUNICIPAL_DATA.permits.find((x) => p.includes(x.type) || x.name.toLowerCase().includes(p)) || null;
      result = match
        ? { permit: match }
        : { availablePermits: MUNICIPAL_DATA.permits };
      break;
    }
    case "check_park_availability": {
      const guests = Number(args.guest_count || 0);
      const fac = String(args.facility || "").toLowerCase();
      const pavilions = MUNICIPAL_DATA.parks.filter((p) => {
        const capOk = !guests || p.maxGuests >= guests;
        const nameOk = !fac || p.name.toLowerCase().includes(fac) || p.id.includes(fac);
        return capOk && nameOk;
      });
      result = {
        pavilions,
        trails: MUNICIPAL_DATA.trails,
      };
      break;
    }
    case "create_311_ticket": {
      if (args.confirmed !== true) {
        result = {
          created: false,
          error: "Confirmation required: read back the category and address and ask the caller to confirm before saving.",
        };
        break;
      }
      const ticket = store.createTicket({
        category: args.category,
        address: args.address,
        description: args.description || `${args.category} reported via voice hotline`,
        urgency: args.urgency === "high" ? "high" : "normal",
        callerMasked,
        callSid,
      });
      const call = callSid ? store.getCall(callSid) : null;
      if (call) call.pendingTicket = null;
      result = { created: true, ticket };
      break;
    }
    case "escalate_emergency_911": {
      const alert = store.recordEmergency({
        callSid,
        callerMasked,
        utterance: rawUtterance,
        reason: args.reason || "llm_escalation",
      });
      result = { escalated: true, alert, message: getEmergencyResponse(language) };
      break;
    }
    default:
      result = { error: `Unknown tool: ${name}` };
  }

  if (store) {
    store.emitEvent("tool_call", {
      callSid,
      tool: name,
      args,
      summary: result.created
        ? `Created ${result.ticket.id}`
        : result.escalated
          ? `Flagged ${result.alert.id}`
          : "Looked up municipal data",
    });
  }
  return result;
}
