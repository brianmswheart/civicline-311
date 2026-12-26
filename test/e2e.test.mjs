import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "../src/server.js";

function createWsReader(ws) {
  const queue = [];
  const waiters = [];
  ws.addEventListener("message", (event) => {
    const parsed = JSON.parse(event.data);
    const next = waiters.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve(parsed);
    } else {
      queue.push(parsed);
    }
  });
  return {
    next(timeoutMs = 4000) {
      if (queue.length > 0) return Promise.resolve(queue.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WebSocket message timed out")), timeoutMs);
        waiters.push({ resolve, reject, timer });
      });
    },
  };
}

async function openWs(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", (err) => reject(err), { once: true });
  });
  return ws;
}

test("CivicLine 311 end-to-end suite (TwiML, ConversationRelay WS, SSE, 311 confirmation, 911 escalation, DTMF Spanish)", async (t) => {
  const { app, store } = await createServer({ llmProvider: "mock", logger: false });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const port = new URL(address).port;
  const httpBase = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  t.after(async () => {
    await app.close();
  });

  await t.test("GET /health and POST /twiml return valid ConversationRelay XML", async () => {
    const healthRes = await fetch(`${httpBase}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.llmProvider, "mock");

    const twimlRes = await fetch(`${httpBase}/twiml`, { method: "POST" });
    assert.equal(twimlRes.status, 200);
    const xml = await twimlRes.text();
    assert.match(xml, /<ConversationRelay /);
    assert.match(xml, /wss:\/\/.*\/ws/);
    assert.match(xml, /dtmfDetection="true"/);
  });

  await t.test("WS ConversationRelay handles hours, parks, two-step 311 confirmation, and SSE broadcast", async () => {
    const seenEvents = [];
    const onDispatch = (ev) => seenEvents.push(ev);
    store.on("dispatch", onDispatch);

    const ws = await openWs(wsUrl);
    const reader = createWsReader(ws);
    ws.send(JSON.stringify({ type: "setup", callSid: "CA-E2E-1", from: "+18455551234" }));

    // 1. Department hours
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "What are the Building & Zoning hours?" }));
    const r1 = await reader.next();
    assert.equal(r1.type, "text");
    assert.equal(r1.last, true);
    assert.match(r1.token, /8:30 AM/);

    // 2. Park pavilion check
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "Any park pavilions for 40 people?" }));
    const r2 = await reader.next();
    assert.match(r2.token, /Oak Grove Pavilion/);

    // 3. First 311 turn asks for confirmation — must NOT create ticket yet
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "There is a streetlight outage at 5th and Main" }));
    const r3 = await reader.next();
    assert.match(r3.token, /confirm/i);
    assert.equal(store.tickets.length, 0);

    // 4. Confirm creates ticket & emits SSE dispatch event
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "Yes, please confirm and submit" }));
    const r4 = await reader.next();
    assert.match(r4.token, /311-3001/);
    assert.equal(store.tickets.length, 1);
    assert.equal(store.tickets[0].category, "Streetlight Outage");
    assert.ok(seenEvents.some((e) => e.type === "ticket_created"));

    // 5. Interrupt frame handled cleanly
    ws.send(JSON.stringify({ type: "interrupt" }));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(store.getCall("CA-E2E-1").bargeIns, 1);

    // 6. DTMF 2 switches session to Spanish
    ws.send(JSON.stringify({ type: "dtmf", digit: "2" }));
    const langMsg = await reader.next();
    assert.equal(langMsg.type, "language");
    assert.equal(langMsg.ttsLanguage, "es-US");
    const esGreeting = await reader.next();
    assert.match(esGreeting.token, /Español activado/);

    ws.close();
    store.off("dispatch", onDispatch);
  });

  await t.test("Deterministic 911 emergency guardrail escalates immediately", async () => {
    const ws = await openWs(wsUrl);
    const reader = createWsReader(ws);
    ws.send(JSON.stringify({ type: "setup", callSid: "CA-EMG-1", from: "+18455559999" }));

    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "I smell a gas leak at 400 River Rd" }));
    const reply = await reader.next();
    assert.match(reply.token, /911/);
    ws.close();

    const stateRes = await fetch(`${httpBase}/api/state`);
    const state = await stateRes.json();
    assert.equal(state.emergencies.length, 1);
    assert.match(state.emergencies[0].utterance, /gas leak/i);
  });

  await t.test("Live /events SSE endpoint streams snapshot and POST /api/simulate-call works", async () => {
    const ac = new AbortController();
    const sseRes = await fetch(`${httpBase}/events`, { signal: ac.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const sseText = new TextDecoder().decode(firstChunk.value);
    assert.match(sseText, /event: snapshot/);
    ac.abort();

    const simRes = await fetch(`${httpBase}/api/simulate-call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callSid: "SIM-TEST-1", text: "What do I need for a rooftop solar permit?" }),
    });
    assert.equal(simRes.status, 200);
    const sim = await simRes.json();
    assert.match(sim.reply, /\$150/);
  });
});
