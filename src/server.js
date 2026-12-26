import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import fastifyFormbody from "@fastify/formbody";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import { CivicStore, MUNICIPAL_DATA } from "./civic-data.js";
import { handleVoiceTurn } from "./llm.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "../public");

function buildWsUrl(req, publicUrl) {
  if (publicUrl) {
    const u = new URL(publicUrl);
    u.protocol = u.protocol === "http:" ? "ws:" : "wss:";
    u.pathname = "/ws";
    u.search = "";
    return u.toString();
  }
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost:3000";
  const protoHeader = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  const wsProto = protoHeader === "http" ? "ws" : "wss";
  return `${wsProto}://${host}/ws`;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildTwiml(wsUrl) {
  const greeting =
    "Hello, you have reached CivicLine 311 for the Town of Millbrook. How can I help you today? Para español, presione dos.";
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="${escapeXml(wsUrl)}" welcomeGreeting="${escapeXml(greeting)}" language="en-US" dtmfDetection="true" interruptible="true" />
  </Connect>
</Response>`;
}

export async function createServer(options = {}) {
  const store = options.store || new CivicStore();
  const config = {
    publicUrl: options.publicUrl ?? process.env.PUBLIC_URL ?? "",
    twilioSid: options.twilioSid ?? process.env.TWILIO_ACCOUNT_SID ?? "",
    twilioAuthToken: options.twilioAuthToken ?? process.env.TWILIO_AUTH_TOKEN ?? "",
    twilioPhoneNumber: options.twilioPhoneNumber ?? process.env.TWILIO_PHONE_NUMBER ?? "",
    llmProvider: options.llmProvider ?? process.env.LLM_PROVIDER ?? "mock",
    llmApiKey: options.llmApiKey ?? process.env.LLM_API_KEY ?? "",
    llmModel: options.llmModel ?? process.env.LLM_MODEL ?? "",
    demoCallPin: options.demoCallPin ?? process.env.DEMO_CALL_PIN ?? "",
  };

  const app = Fastify({ logger: options.logger ?? false });
  await app.register(fastifyFormbody);
  await app.register(fastifyWebsocket);
  await app.register(fastifyStatic, { root: PUBLIC_DIR, prefix: "/" });

  const outboundRateLimit = new Map();

  app.get("/health", async () => ({
    ok: true,
    service: "civicline-311",
    town: MUNICIPAL_DATA.town,
    twilioConfigured: Boolean(config.twilioSid && config.twilioAuthToken && config.twilioPhoneNumber),
    llmProvider: config.llmProvider,
    activeCalls: store.getSnapshot().activeCalls,
    ticketCount: store.tickets.length,
    emergencyCount: store.emergencies.length,
  }));

  const twimlHandler = async (req, reply) => {
    const wsUrl = buildWsUrl(req, config.publicUrl);
    reply.header("Content-Type", "text/xml; charset=utf-8").send(buildTwiml(wsUrl));
  };
  app.get("/twiml", twimlHandler);
  app.post("/twiml", twimlHandler);

  app.get("/api/state", async () => ({
    ...store.getSnapshot(),
    twilioConfigured: Boolean(config.twilioSid && config.twilioAuthToken && config.twilioPhoneNumber),
    llmProvider: config.llmProvider,
  }));

  // Real-time Server-Sent Events stream for the WCAG 2.1 AA Dispatch Dashboard
  app.get("/events", async (req, reply) => {
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    reply.raw.write(`event: snapshot\ndata: ${JSON.stringify(store.getSnapshot())}\n\n`);

    const onDispatch = (event) => {
      reply.raw.write(`event: dispatch\ndata: ${JSON.stringify(event)}\n\n`);
    };
    store.on("dispatch", onDispatch);

    const heartbeat = setInterval(() => {
      reply.raw.write(": heartbeat\n\n");
    }, 20000);

    req.raw.on("close", () => {
      clearInterval(heartbeat);
      store.off("dispatch", onDispatch);
    });
    return reply;
  });

  // Browser simulator endpoint so judges & visitors can test live multi-turn calls without dialing
  app.post("/api/simulate-call", async (req, reply) => {
    const body = req.body || {};
    const text = String(body.text || "").trim();
    if (!text) return reply.code(400).send({ error: "Please enter a message to simulate." });

    const requestedSid = String(body.callSid || "").trim();
    let call = requestedSid ? store.getCall(requestedSid) : null;
    if (!call) {
      const callSid = requestedSid || `SIM-${Date.now()}`;
      call = store.startCall({
        callSid,
        from: body.from || "Browser Simulator",
        source: "simulator",
        language: body.language || "en-US",
      });
    } else if (body.language && body.language !== call.language) {
      store.setLanguage(call.callSid, body.language);
    }

    const answer = await handleVoiceTurn({ call, utterance: text, store, config });
    return {
      callSid: call.callSid,
      language: call.language,
      emergencyFlag: call.emergencyFlag,
      reply: answer,
      snapshot: store.getSnapshot(),
    };
  });

  // Rate-limited outbound Twilio call trigger for judge testing (requires live Twilio credentials)
  app.post("/api/outbound-call", async (req, reply) => {
    if (!config.twilioSid || !config.twilioAuthToken || !config.twilioPhoneNumber) {
      return reply.code(501).send({
        error: "Twilio credentials not configured on this server.",
        setup: "Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER, and PUBLIC_URL in .env to enable live PSTN outbound calls.",
      });
    }
    const body = req.body || {};
    if (config.demoCallPin && String(body.pin || "") !== config.demoCallPin) {
      return reply.code(403).send({ error: "Invalid demo call PIN." });
    }
    const to = String(body.to || "").trim();
    if (!/^\+[1-9]\d{7,14}$/.test(to)) {
      return reply.code(400).send({ error: "Enter a valid E.164 phone number (e.g. +15551234567)." });
    }
    const ip = req.ip || "local";
    const lastTs = outboundRateLimit.get(ip) || 0;
    if (Date.now() - lastTs < 60000) {
      return reply.code(429).send({ error: "Please wait 60 seconds between test calls." });
    }
    outboundRateLimit.set(ip, Date.now());

    const base = config.publicUrl || `https://${req.headers.host}`;
    const auth = Buffer.from(`${config.twilioSid}:${config.twilioAuthToken}`).toString("base64");
    const form = new URLSearchParams({
      To: to,
      From: config.twilioPhoneNumber,
      Url: `${base.replace(/\/$/, "")}/twiml`,
    });
    const twilioRes = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.twilioSid)}/Calls.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      }
    );
    const data = await twilioRes.json();
    if (!twilioRes.ok) {
      return reply.code(twilioRes.status).send({ error: data?.message || "Twilio call request failed." });
    }
    return { ok: true, callSid: data.sid, status: data.status };
  });

  // Twilio ConversationRelay WebSocket handler
  app.get("/ws", { websocket: true }, (socket) => {
    let callSid = null;
    let activeAbort = null;

    const sendJson = (payload) => {
      if (socket.readyState === 1) socket.send(JSON.stringify(payload));
    };

    socket.on("message", async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }

      if (msg.type === "setup") {
        callSid = msg.callSid || `CA-${Date.now()}`;
        store.startCall({
          callSid,
          from: msg.from || "Caller",
          source: "twilio",
          language: msg.language || "en-US",
        });
        return;
      }

      if (!callSid) {
        callSid = `CA-${Date.now()}`;
        store.startCall({ callSid, from: "Caller", source: "twilio", language: "en-US" });
      }
      const call = store.getCall(callSid);

      if (msg.type === "interrupt") {
        if (activeAbort) {
          activeAbort.abort();
          activeAbort = null;
        }
        store.recordBargeIn(callSid);
        return;
      }

      if (msg.type === "dtmf") {
        const digit = String(msg.digit || "");
        if (digit === "2") {
          store.setLanguage(callSid, "es-US");
          sendJson({ type: "language", ttsLanguage: "es-US", transcriptionLanguage: "es-US" });
          const text =
            "Español activado. Soy CivicLine 311 de Millbrook. ¿En qué puedo ayudarle hoy?";
          store.addTranscript(callSid, "assistant", text, { dtmf: "2" });
          sendJson({ type: "text", token: text, last: true });
        } else if (digit === "0") {
          const text =
            "The Millbrook main desk is 555-0100, open Monday through Friday 8:30 AM to 4:30 PM. Our ADA Accessibility Coordinator is 555-0130.";
          store.addTranscript(callSid, "assistant", text, { dtmf: "0" });
          sendJson({ type: "text", token: text, last: true });
        }
        return;
      }

      if (msg.type === "prompt") {
        if (activeAbort) activeAbort.abort();
        activeAbort = new AbortController();
        const currentAbort = activeAbort;
        try {
          const reply = await handleVoiceTurn({
            call,
            utterance: msg.voicePrompt || "",
            store,
            config,
            signal: currentAbort.signal,
          });
          if (!currentAbort.signal.aborted) {
            sendJson({ type: "text", token: reply, last: true });
          }
        } catch (err) {
          if (err?.name !== "AbortError") {
            sendJson({
              type: "text",
              token: "Sorry, I hit a temporary issue. Please try saying that again or call the main desk at 555-0100.",
              last: true,
            });
          }
        } finally {
          if (activeAbort === currentAbort) activeAbort = null;
        }
      }
    });

    socket.on("close", () => {
      if (activeAbort) activeAbort.abort();
      if (callSid) store.endCall(callSid);
    });
  });

  return { app, store, config };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "0.0.0.0";
  const { app } = await createServer({ logger: true });
  await app.listen({ port, host });
  console.log(`CivicLine 311 listening on http://${host}:${port}`);
}
