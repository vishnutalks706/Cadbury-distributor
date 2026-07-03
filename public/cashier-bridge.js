(function () {
  const qs = (selector) => document.querySelector(selector);
  const qsa = (selector) => Array.from(document.querySelectorAll(selector));
  let backendContext = null;

  function formBody(values) {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
      body.set(key, typeof value === "string" ? value : JSON.stringify(value));
    }
    return body;
  }

  function csrfToken() {
    return document.querySelector('meta[name="csrf-token"]')?.content || "";
  }

  async function api(path, values = null) {
    const response = await fetch(path, values ? {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-CSRF-Token": csrfToken() },
      body: formBody(values)
    } : undefined);
    const payload = await response.json();
    if (!payload.ok) throw new Error(payload.error || "Backend action failed");
    if (payload.context) backendContext = payload.context;
    return payload;
  }

  async function refreshContext() {
    const payload = await api("/api/cashier/context");
    backendContext = payload.context;
    applyBackendDataToPrototype();
    if (typeof initCashier === "function") initCashier();
    return backendContext;
  }

  function applyBackendDataToPrototype() {
    const context = backendContext;
    if (!context) return;

    if (context.user) {
      S.currentUser = { name: context.user.name, role: "cashier" };
      S.role = "cashier";
    }

    if (context.pending) {
      D.cashier.pending = context.pending;
    }
    if (context.verified) {
      D.cashier.verified = context.verified;
    }

    if (context.dispatches) {
      D.supervisor.dispatches = context.dispatches;
    }

    if (context.stats) {
      const expEl = qs('#cash-kpi-expected');
      if (expEl) expEl.textContent = context.stats.expected;
      const verEl = qs('#cash-kpi-verified');
      if (verEl) verEl.textContent = context.stats.verified;
      const upiEl = qs('#cash-kpi-upi');
      if (upiEl) upiEl.textContent = context.stats.upi;
    }
  }

  async function verifySubmit(e) {
    e.preventDefault();
    if (!S.activeHandover) return;
    const item = S.activeHandover;

    let countedTotal = 0;
    const breakdown = {};
    qsa('.denom-inp').forEach(inp => {
      const denom = inp.dataset.denom;
      const qty = parseFloat(inp.value) || 0;
      if (qty > 0) {
        breakdown[denom] = qty;
      }
      countedTotal += denom * qty;
    });

    const note = qs('#modal-ho-notes').value.trim();

    try {
      await api("/api/cashier/verify", {
        handover_id: item.id,
        received_amount: countedTotal,
        notes: note,
        breakdown: breakdown
      });

      qs('#cashier-modal').style.display = 'none';
      S.activeHandover = null;

      await refreshContext();
      if (typeof toast === "function") {
        const ok = countedTotal === item.amt;
        toast(ok ? `Verified ${item.emp}: Match` : `Verified ${item.emp}: Mismatch exception logged`);
      }
    } catch (err) {
      if (typeof toast === "function") toast(err.message, "error");
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const hoVerifySubmit = qs('#btn-submit-ho-verify');
    if (hoVerifySubmit) {
      const newSubmit = hoVerifySubmit.cloneNode(true);
      hoVerifySubmit.parentNode.replaceChild(newSubmit, hoVerifySubmit);
      newSubmit.addEventListener('click', verifySubmit);
    }

    refreshContext().catch(err => console.error("Error loading cashier context:", err));
  });
})();
