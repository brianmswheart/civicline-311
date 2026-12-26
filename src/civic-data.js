import { EventEmitter } from "node:events";

export const MUNICIPAL_DATA = {
  town: "Town of Millbrook",
  mainDesk: "555-0100",
  address: "100 Civic Plaza, Millbrook",
  departments: [
    {
      id: "clerk",
      name: "City Clerk & Records",
      services: "Public records, meeting agendas, voter info, vital certificates",
      hours: "Monday–Friday, 8:30 AM to 4:30 PM",
      hoursEs: "Lunes a viernes, de 8:30 a. m. a 4:30 p. m.",
      phone: "555-0101",
    },
    {
      id: "building",
      name: "Building & Zoning",
      services: "Fence, deck, roof, and rooftop solar permits and inspections",
      hours: "Monday–Friday, 8:30 AM to 4:00 PM",
      hoursEs: "Lunes a viernes, de 8:30 a. m. a 4:00 p. m.",
      phone: "555-0110",
    },
    {
      id: "public_works",
      name: "Public Works (311)",
      services: "Potholes, streetlight outages, curbs, fallen limbs, trash pickup",
      hours: "Monday–Friday, 7:30 AM to 4:00 PM",
      hoursEs: "Lunes a viernes, de 7:30 a. m. a 4:00 p. m.",
      phone: "555-0120",
    },
    {
      id: "accessibility",
      name: "Accessibility Coordinator (ADA / Title II)",
      services: "WCAG 2.1 AA feedback, effective communication, and accommodations",
      hours: "Monday–Friday, 9:00 AM to 4:00 PM",
      hoursEs: "Lunes a viernes, de 9:00 a. m. a 4:00 p. m.",
      phone: "555-0130",
    },
    {
      id: "parks",
      name: "Parks & Recreation",
      services: "Park pavilions, athletic fields, trails, and community rentals",
      hours: "Daily, 6:00 AM to 10:00 PM (Office M–F 8:30 AM–4:30 PM)",
      hoursEs: "Todos los días, de 6:00 a. m. a 10:00 p. m. (Oficina L–V 8:30 a. m.–4:30 p. m.)",
      phone: "555-0142",
    },
  ],
  permits: [
    {
      type: "fence",
      name: "Residential Fence Permit",
      fee: "$45",
      timeline: "5–7 business days",
      documents: "Property plot plan showing setbacks, fence height, and material specs",
    },
    {
      type: "deck",
      name: "Residential Deck Permit",
      fee: "$110",
      timeline: "10–14 business days",
      documents: "Structural framing sketch, footing depth, and site layout",
    },
    {
      type: "roof",
      name: "Re-Roofing Permit",
      fee: "$75",
      timeline: "3–5 business days",
      documents: "Licensed contractor info and shingle/membrane material sheet",
    },
    {
      type: "solar",
      name: "Rooftop Solar Permit",
      fee: "$150",
      timeline: "10–15 business days",
      documents: "Stamped electrical single-line diagram, roof attachment layout, and utility interconnection form",
    },
  ],
  parks: [
    {
      id: "oak-grove",
      name: "Oak Grove Pavilion",
      maxGuests: 60,
      dailyFee: "$125/day",
      amenities: "Restrooms, 8 picnic tables, power outlets, paved ADA path",
      available: true,
    },
    {
      id: "riverfront-shelter",
      name: "Riverfront Shelter",
      maxGuests: 35,
      dailyFee: "$85/day",
      amenities: "Water view, charcoal grill, 5 tables, accessible parking",
      available: true,
    },
    {
      id: "meadow-field",
      name: "Meadow Athletic Field #1",
      maxGuests: 120,
      dailyFee: "$175/day",
      amenities: "Soccer/softball striping, bleachers, evening lights",
      available: true,
    },
  ],
  trails: [
    { name: "Riverfront Greenway", status: "Open", notes: "Paved ADA accessible loop, dry conditions" },
    { name: "Oak Ridge Loop", status: "Open", notes: "Gravel surface, mild slope" },
    { name: "Creek Crossing Trail", status: "Caution", notes: "Minor mud near east footbridge" },
  ],
};

export function maskPhone(raw) {
  if (!raw || typeof raw !== "string") return "Unknown";
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 4) return "Sim";
  return `***-***-${digits.slice(-4)}`;
}

export class CivicStore extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(100);
    this.calls = new Map();
    this.tickets = [];
    this.emergencies = [];
    this.ticketSeq = 3001;
    this.emergencySeq = 901;
  }

  emitEvent(type, payload) {
    const event = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type,
      timestamp: new Date().toISOString(),
      payload,
    };
    this.emit("dispatch", event);
    return event;
  }

  startCall({ callSid, from, source = "twilio", language = "en-US" }) {
    const call = {
      callSid,
      callerMasked: maskPhone(from),
      source,
      language,
      status: "active",
      startedAt: new Date().toISOString(),
      endedAt: null,
      bargeIns: 0,
      emergencyFlag: false,
      pendingTicket: null,
      transcript: [],
      history: [],
    };
    this.calls.set(callSid, call);
    this.emitEvent("call_started", {
      callSid: call.callSid,
      callerMasked: call.callerMasked,
      source: call.source,
      language: call.language,
      startedAt: call.startedAt,
    });
    return call;
  }

  getCall(callSid) {
    return this.calls.get(callSid) || null;
  }

  addTranscript(callSid, role, text, extra = {}) {
    const call = this.calls.get(callSid);
    if (!call) return null;
    const entry = {
      role,
      text,
      timestamp: new Date().toISOString(),
      ...extra,
    };
    call.transcript.push(entry);
    this.emitEvent("transcript", { callSid, entry });
    return entry;
  }

  recordBargeIn(callSid) {
    const call = this.calls.get(callSid);
    if (!call) return;
    call.bargeIns += 1;
    this.emitEvent("barge_in", { callSid, bargeIns: call.bargeIns });
  }

  setLanguage(callSid, language) {
    const call = this.calls.get(callSid);
    if (!call) return;
    call.language = language;
    this.emitEvent("language_changed", { callSid, language });
  }

  endCall(callSid) {
    const call = this.calls.get(callSid);
    if (!call || call.status === "ended") return;
    call.status = "ended";
    call.endedAt = new Date().toISOString();
    this.emitEvent("call_ended", {
      callSid,
      endedAt: call.endedAt,
      status: call.status,
    });
  }

  createTicket({ category, address, description, urgency = "normal", callerMasked = "Sim", callSid = null }) {
    const ticket = {
      id: `311-${this.ticketSeq++}`,
      category: String(category || "General Service Request").trim(),
      address: String(address || "Unspecified location").trim(),
      description: String(description || "").trim(),
      urgency: urgency === "high" ? "high" : "normal",
      callerMasked,
      callSid,
      status: "Open (Demo)",
      createdAt: new Date().toISOString(),
    };
    this.tickets.unshift(ticket);
    this.emitEvent("ticket_created", ticket);
    return ticket;
  }

  recordEmergency({ callSid = null, callerMasked = "Sim", utterance = "", reason = "emergency_phrase" }) {
    const alert = {
      id: `EMG-${this.emergencySeq++}`,
      callSid,
      callerMasked,
      utterance: String(utterance || "").slice(0, 240),
      reason,
      action: "Caller instructed to hang up and dial 911 immediately",
      createdAt: new Date().toISOString(),
    };
    this.emergencies.unshift(alert);
    const call = callSid ? this.calls.get(callSid) : null;
    if (call) call.emergencyFlag = true;
    this.emitEvent("emergency_911", alert);
    return alert;
  }

  getSnapshot() {
    const calls = [...this.calls.values()]
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
      .slice(0, 25)
      .map(({ history, ...pub }) => pub);
    return {
      town: MUNICIPAL_DATA.town,
      activeCalls: calls.filter((c) => c.status === "active").length,
      totalCalls: this.calls.size,
      calls,
      tickets: this.tickets.slice(0, 50),
      emergencies: this.emergencies.slice(0, 20),
      departments: MUNICIPAL_DATA.departments,
      parks: MUNICIPAL_DATA.parks,
      trails: MUNICIPAL_DATA.trails,
    };
  }
}
