let currentCallSid = `SIM-${Date.now()}`;

const connBadge = document.getElementById("conn-badge");
const statActive = document.getElementById("stat-active");
const statTickets = document.getElementById("stat-tickets");
const statEmergencies = document.getElementById("stat-emergencies");
const emergencyBanner = document.getElementById("emergency-banner");
const emergencyText = document.getElementById("emergency-text");
const ticketsList = document.getElementById("tickets-list");
const callsList = document.getElementById("calls-list");
const deptList = document.getElementById("dept-list");
const parkList = document.getElementById("park-list");
const simForm = document.getElementById("sim-form");
const simInput = document.getElementById("sim-input");
const simLang = document.getElementById("sim-lang");
const simReset = document.getElementById("sim-reset");

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderSnapshot(snap) {
  if (!snap) return;
  statActive.textContent = String(snap.activeCalls ?? 0);
  statTickets.textContent = String((snap.tickets || []).length);
  statEmergencies.textContent = String((snap.emergencies || []).length);

  if (snap.emergencies && snap.emergencies.length > 0) {
    const latest = snap.emergencies[0];
    emergencyBanner.classList.remove("hidden");
    emergencyText.textContent = `${latest.id} (${latest.callerMasked}): "${latest.utterance}" — ${latest.action}.`;
  } else {
    emergencyBanner.classList.add("hidden");
  }

  if (!snap.tickets || snap.tickets.length === 0) {
    ticketsList.innerHTML = `<p class="empty-state">No 311 tickets logged yet. Use the simulator or dial the Twilio number.</p>`;
  } else {
    ticketsList.innerHTML = snap.tickets
      .map(
        (t) => `<article class="item-card">
          <strong>${esc(t.id)} — ${esc(t.category)}</strong>
          <div>${esc(t.address)} · <span class="badge badge-neutral">${esc(t.status)}</span></div>
          <div class="muted">${esc(t.description)} (Caller: ${esc(t.callerMasked)})</div>
        </article>`
      )
      .join("");
  }

  if (!snap.calls || snap.calls.length === 0) {
    callsList.innerHTML = `<p class="empty-state">Waiting for inbound calls or simulated test calls…</p>`;
  } else {
    callsList.innerHTML = snap.calls
      .map((c) => {
        const lines = (c.transcript || [])
          .map(
            (m) =>
              `<p class="transcript-line"><strong>${esc(m.role === "caller" ? "Caller" : "CivicLine")}:</strong> ${esc(m.text)}</p>`
          )
          .join("");
        const badgeClass = c.emergencyFlag ? "badge-danger" : c.status === "active" ? "badge-live" : "badge-neutral";
        return `<article class="item-card ${c.emergencyFlag ? "item-danger" : ""}">
          <div><strong>${esc(c.callSid)}</strong> · Caller ${esc(c.callerMasked)} · ${esc(c.language)}
            <span class="badge ${badgeClass}">${esc(c.emergencyFlag ? "911 Flagged" : c.status)}</span>
            ${c.bargeIns ? `<span class="badge badge-neutral">Barge-ins: ${esc(c.bargeIns)}</span>` : ""}
          </div>
          ${lines || `<p class="muted">Call connected — waiting for first utterance.</p>`}
        </article>`;
      })
      .join("");
  }

  if (snap.departments && deptList.children.length === 0) {
    deptList.innerHTML = snap.departments
      .map((d) => `<li><strong>${esc(d.name)}</strong> (${esc(d.phone)}) — ${esc(d.hours)}</li>`)
      .join("");
  }

  if (snap.parks && parkList.children.length === 0) {
    const pHtml = snap.parks.map(
      (p) => `<li><strong>${esc(p.name)}</strong> — up to ${esc(p.maxGuests)} guests, ${esc(p.dailyFee)}</li>`
    );
    const tHtml = (snap.trails || []).map(
      (t) => `<li>Trail: <strong>${esc(t.name)}</strong> — ${esc(t.status)} (${esc(t.notes)})</li>`
    );
    parkList.innerHTML = [...pHtml, ...tHtml].join("");
  }
}

async function refreshState() {
  try {
    const res = await fetch("/api/state");
    if (res.ok) renderSnapshot(await res.json());
  } catch {
    // ignore transient poll error
  }
}

function connectStream() {
  const es = new EventSource("/events");
  es.addEventListener("open", () => {
    connBadge.textContent = "Live stream connected";
    connBadge.className = "badge badge-live";
  });
  es.addEventListener("snapshot", (ev) => {
    renderSnapshot(JSON.parse(ev.data));
  });
  es.addEventListener("dispatch", () => {
    refreshState();
  });
  es.addEventListener("error", () => {
    connBadge.textContent = "Reconnecting…";
    connBadge.className = "badge badge-neutral";
  });
}

simForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = simInput.value.trim();
  if (!text) return;
  simInput.value = "";
  const res = await fetch("/api/simulate-call", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callSid: currentCallSid, language: simLang.value, text }),
  });
  if (res.ok) {
    const data = await res.json();
    renderSnapshot(data.snapshot);
  }
  simInput.focus();
});

simReset.addEventListener("click", () => {
  currentCallSid = `SIM-${Date.now()}`;
  simInput.focus();
});

document.querySelectorAll(".chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    simInput.value = btn.dataset.phrase || "";
    simInput.focus();
  });
});

connectStream();
