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
    const payload = await api("/api/supervisor/context");
    backendContext = payload.context;
    applyBackendDataToPrototype();
    updateDropdowns();
    if (typeof initSupervisor === "function") initSupervisor();
    return backendContext;
  }

  function populateSelect(id, items) {
    const el = qs(id);
    if (!el) return;
    el.replaceChildren();
    for (const item of items || []) {
      const option = document.createElement("option");
      option.value = item.name || "";
      option.textContent = item.name || "";
      el.appendChild(option);
    }
  }

  function updateDropdowns() {
    if (!backendContext) return;
    populateSelect("#f-route", backendContext.routes);
    populateSelect("#f-vehicle", backendContext.vehicles);
    populateSelect("#f-driver", backendContext.employees);
    
    const helperEl = qs("#f-helper");
    if (helperEl && backendContext.employees) {
      helperEl.replaceChildren();
      const emptyOption = document.createElement("option");
      emptyOption.value = "";
      emptyOption.textContent = "None";
      helperEl.appendChild(emptyOption);
      for (const employee of backendContext.employees) {
        const option = document.createElement("option");
        option.value = employee.name || "";
        option.textContent = employee.name || "";
        helperEl.appendChild(option);
      }
    }
  }

  function applyBackendDataToPrototype() {
    const context = backendContext;
    if (!context) return;

    if (context.user) {
      S.currentUser = { name: context.user.name, role: "supervisor" };
      S.role = "supervisor";
    }

    D.supervisor.dispatches = context.dispatches || [];
    D.supervisor.blocking = context.blocking || [];
    D.supervisor.ready = context.ready || [];
    D.supervisor.expenses = context.expenses || [];
    D.supervisor.returns = context.returns || [];
    D.supervisor.problems = context.problems || [];
    D.supervisor.closed = context.closed || [];
    D.owner.products = (context.products || D.owner.products || []).map(p => ({ ...p, zone: p.storage_zone || p.zone || "shaded" }));
  }

  async function handleCreateDispatch(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    const route = qs("#f-route")?.value || "";
    const vehicle = qs("#f-vehicle")?.value || "";
    const driver = qs("#f-driver")?.value || "";
    const helper = qs("#f-helper")?.value || "";
    const target = qs("#f-target")?.value || "0";
    const notes = qs("#f-notes")?.value || "";

    try {
      await api("/api/supervisor/dispatch", {
        route_name: route,
        vehicle_name: vehicle,
        driver_name: driver,
        helper_name: helper,
        target_amount: target,
        notes
      });
      applyBackendDataToPrototype();
      if (typeof initSupervisor === "function") initSupervisor();
      if (typeof toast === "function") toast(`Dispatch synced: ${driver} → ${route}`);
    } catch (error) {
      if (typeof toast === "function") toast(error.message, "error");
    }
  }

  async function handleRecordInward(event) {
    event.preventDefault();
    event.stopImmediatePropagation();

    const checkedRows = qsa('#bulk-inward-list .bulk-inward-row.selected');
    if (checkedRows.length === 0) {
      if (typeof toast === "function") toast('Please check at least one product to save stock received.', 'error');
      return;
    }
    const invoice = qs('#f-si-invoice')?.value.trim() || 'N/A';
    const notes = qs('#f-si-notes')?.value?.trim() || '';
    const records = [];
    let isValid = true;
    
    checkedRows.forEach(row => {
      const chk = row.querySelector('.bulk-inward-chk');
      const name = chk.dataset.name;
      const qtyInp = row.querySelector('.qty-inp');
      const dmgInp = row.querySelector('.dmg-inp');
      const qtyVal = parseInt(qtyInp.value, 10);
      const dmgVal = parseInt(dmgInp.value, 10) || 0;
      
      if (isNaN(qtyVal) || qtyVal <= 0) {
        if (typeof toast === "function") toast(`Please enter a valid quantity for ${name}`, 'error');
        qtyInp.focus();
        isValid = false;
        return;
      }
      const pObj = D.owner.products.find(p => p.name === name);
      const zone = pObj ? pObj.zone : 'shaded';
      records.push({ name, qty: qtyVal, dmg: dmgVal, zone });
    });
    
    if (!isValid) return;

    try {
      await api("/api/supervisor/inward", {
        invoice,
        notes,
        records: JSON.stringify(records)
      });

      // Clear checked rows and invoice
      checkedRows.forEach(row => {
        row.classList.remove('selected');
        const chk = row.querySelector('.bulk-inward-chk');
        if (chk) chk.checked = false;
        row.querySelectorAll('.bulk-inward-inp').forEach(inp => {
          inp.value = '';
          inp.disabled = true;
        });
      });
      const invEl = qs('#f-si-invoice');
      if (invEl) invEl.value = '';

      applyBackendDataToPrototype();
      if (typeof initSupervisor === "function") initSupervisor();
      if (typeof toast === "function") toast(`Stock received saved ✓ (Invoice: ${invoice})`);
    } catch (error) {
      if (typeof toast === "function") toast(error.message, "error");
    }
  }

  async function handleClicks(e) {
    // 1. Close dispatch
    const clBtn = e.target.closest('.btn-close-c,.btn-close-p,.btn-close-e');
    if (clBtn) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const assignmentId = clBtn.dataset.did;
      const isClean = clBtn.classList.contains('btn-close-c');
      const isPend = clBtn.classList.contains('btn-close-p');
      const close_type = isClean ? "clean" : isPend ? "pending" : "exception";
      
      const notes = prompt(`Enter closing notes for this route (optional):`) || "";
      
      try {
        await api("/api/supervisor/close", {
          assignment_id: assignmentId,
          close_type,
          notes
        });
        applyBackendDataToPrototype();
        if (typeof initSupervisor === "function") initSupervisor();
        if (typeof toast === "function") toast(`Dispatch closed ${isClean ? 'clean ✓' : isPend ? 'with pending' : 'with exception'}`);
      } catch (err) {
        if (typeof toast === "function") toast(err.message, "error");
      }
      return;
    }

    // 2. Resolve blocking exception
    const resBlk = e.target.closest('.block-card .btn-resolve');
    if (resBlk) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const exceptionId = resBlk.dataset.bid;
      const card = resBlk.closest('.block-card');
      const notes = card.querySelector('.resolve-inp')?.value || '';

      try {
        await api("/api/supervisor/exception", {
          exception_id: exceptionId,
          notes
        });
        applyBackendDataToPrototype();
        if (typeof initSupervisor === "function") initSupervisor();
        if (typeof toast === "function") toast('Exception resolved ✓');
      } catch (err) {
        if (typeof toast === "function") toast(err.message, "error");
      }
      return;
    }

    // 3. Approve/Reject Expense or Return or Problem
    const ba = e.target.closest('.ba');
    const br = e.target.closest('.br');
    const bres = e.target.closest('.appr-item .bres');
    
    if (ba || br || bres) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const aid = (ba || br || bres).dataset.aid;
      
      try {
        if (aid.startsWith("exp_")) {
          const status = ba ? "approved" : "rejected";
          await api("/api/supervisor/expense", { id: aid, status });
          if (typeof toast === "function") toast(ba ? 'Expense Approved ✓' : 'Expense Rejected');
        } else if (aid.startsWith("ret_")) {
          const status = ba ? "received_by_office" : "disputed";
          await api("/api/supervisor/return", { id: aid, status });
          if (typeof toast === "function") toast(ba ? 'Return Received ✓' : 'Return Disputed');
        } else if (aid.startsWith("prob_")) {
          await api("/api/supervisor/problem", { id: aid, status: "resolved" });
          if (typeof toast === "function") toast('Problem Resolved ✓');
        }
        applyBackendDataToPrototype();
        if (typeof initSupervisor === "function") initSupervisor();
      } catch (err) {
        if (typeof toast === "function") toast(err.message, "error");
      }
      return;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    // Intercept dispatch create
    const createBtn = qs('#btn-create-dispatch');
    if (createBtn) {
      const newBtn = createBtn.cloneNode(true);
      createBtn.parentNode.replaceChild(newBtn, createBtn);
      newBtn.addEventListener("click", handleCreateDispatch);
    }

    // Intercept bulk inward save
    const inwardBtn = qs('#btn-record-inward');
    if (inwardBtn) {
      const newBtn = inwardBtn.cloneNode(true);
      inwardBtn.parentNode.replaceChild(newBtn, inwardBtn);
      newBtn.addEventListener("click", handleRecordInward);
    }

    // Capture global supervisor clicks
    document.addEventListener("click", handleClicks, true);

    refreshContext().catch(err => console.error("Error loading supervisor context:", err));
  });
})();
