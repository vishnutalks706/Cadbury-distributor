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
    const payload = await api("/api/employee/context");
    backendContext = payload.context;
    return backendContext;
  }

  function shortName(name) {
    return String(name || "Ramesh").split(/\s+/)[0] || "Ramesh";
  }

  function loadedItems() {
    return qsa(".ld-item").map((row) => {
      const id = row.dataset.pid;
      const product = D.driver.load.find((item) => item.id === id) || {};
      return {
        id,
        name: product.name || row.querySelector(".ld-name")?.textContent || "Loaded item",
        quantity: row.querySelector(".ld-inp")?.value || product.qty || 0,
        unit: product.unit || row.querySelector(".ld-unit")?.textContent || "case"
      };
    }).filter((item) => Number(item.quantity) > 0);
  }

  function stepperItems(source) {
    return D.driver.load.map((product) => ({
      id: product.id,
      name: product.name,
      quantity: source[product.id] || 0,
      unit: product.unit || "case"
    })).filter((item) => Number(item.quantity) > 0);
  }

  function selectedTag(containerSelector, dataName) {
    const selected = qs(`${containerSelector} .tag.on`);
    return selected ? selected.dataset[dataName] || selected.textContent.trim() : "";
  }

  function applyBackendDataToPrototype() {
    const context = backendContext;
    if (!context || !context.assignment) {
      if (typeof toast === "function") toast("No dispatch assigned for today");
      return;
    }

    const driverName = shortName(context.user.name);
    const backendRole = context.user.role_type || "driver";
    S.currentUser = { name: driverName, role: backendRole };
    S.role = backendRole;
    D.driver.name = driverName;

    const vehicle = context.assignment.vehicle;
    const route = context.assignment.coverage || context.assignment.route;
    const dispatch = {
      id: context.assignment.id,
      date: "Today",
      route,
      vehicle,
      driver: driverName,
      helper: context.assignment.helper || "None",
      status: context.assignment.status,
      loaded: "",
      delivered: "",
      returned: "",
      diff: "",
      collections: "",
      cashV: "",
      upi: "",
      problems: 0
    };
    D.supervisor.dispatches = [dispatch, ...D.supervisor.dispatches.filter((item) => item.driver !== driverName)];

    if (context.loadedItems && context.loadedItems.length) {
      D.driver.load = context.loadedItems.map((item, index) => ({
        id: item.id || `loaded_${index}`,
        name: item.name,
        qty: item.qty,
        unit: item.unit
      }));
    }

    S.totalCash = context.summary?.cashReported || 0;
    S.totalUpi = context.summary?.upiPending || 0;
    S.totalCredit = context.summary?.creditRecorded || 0;
    S.expenses = (context.expenses || []).map((item) => ({
      id: item.id,
      cat: item.category,
      amt: Math.round(Number(item.amount || 0) / 100)
    }));
  }

  function markBackendAttendance() {
    if (!backendContext?.attendance) return;
    S.attDone = true;
    qs("#att-card")?.classList.add("marked");
    const icon = qs("#att-ic");
    if (icon) icon.textContent = "✓";
    const text = qs("#att-txt");
    if (text) text.textContent = "Attendance marked";
    const button = qs("#btn-att");
    if (button) button.textContent = "Go to Loading →";
  }

  function applyBackendVisits() {
    if (!backendContext?.stops) return;
    S.visits = {};
    const collectionsByShop = new Map();
    for (const collection of backendContext.collections || []) {
      const key = String(collection.retailer_name || "").toLowerCase();
      collectionsByShop.set(key, (collectionsByShop.get(key) || 0) + Math.round(Number(collection.amount || 0) / 100));
    }
    for (const stop of backendContext.stops) {
      const shop = D.driver.shops.find((item) => item.name.toLowerCase() === String(stop.retailer_name || "").toLowerCase());
      if (!shop) continue;
      const status = stop.delivery_status === "shop_closed" ? "closed" : stop.delivery_status === "rejected" ? "refused" : "delivered";
      S.visits[shop.id] = {
        status,
        method: "cash",
        amt: collectionsByShop.get(shop.name.toLowerCase()) || 0
      };
    }
    qsa(".shop-row").forEach((row) => {
      row.classList.remove("visited", "refused", "closed-s", "next");
      const visit = S.visits[row.dataset.sid];
      if (!visit) return;
      row.classList.add(visit.status === "delivered" ? "visited" : visit.status === "refused" ? "refused" : "closed-s");
      const icon = row.querySelector(".shop-ic");
      if (icon) icon.textContent = visit.status === "delivered" ? "✓" : visit.status === "refused" ? "✗" : "—";
      const amount = row.querySelector(".shop-amt");
      if (amount) amount.textContent = visit.amt ? fmt(visit.amt) : "";
    });
    const next = qsa(".shop-row").find((row) => !S.visits[row.dataset.sid]);
    if (next) next.classList.add("next");
    if (typeof updProg === "function") updProg();
  }

  function showBackendStage() {
    if (!backendContext?.assignment) return;
    const assignment = backendContext.assignment;
    if (!backendContext.attendance) {
      setStage(0);
      return;
    }
    markBackendAttendance();
    if (assignment.status === "active") {
      setStage(3);
      applyBackendVisits();
      return;
    }
    if (assignment.status === "ended" || assignment.status.startsWith("closed")) {
      setStage(4);
      return;
    }
    if (backendContext.loadedItems?.length || assignment.packages_confirmed_at) {
      setStage(2);
      return;
    }
    setStage(1);
  }

  function syncPrototypeFromBackend() {
    applyBackendDataToPrototype();
    if (typeof show === "function") show("driver");
    const context = backendContext;
    if (context?.assignment) {
      const nameVal = shortName(context.user.name);
      const vehicleVal = context.assignment.vehicle;
      const routeVal = context.assignment.coverage || context.assignment.route;
      const helperVal = context.assignment.helper || "None";

      qs("#welcome-profile-val").textContent = nameVal;
      qs("#welcome-vehicle-val").textContent = vehicleVal;
      qs("#welcome-route-val").textContent = routeVal;
      qs("#welcome-helper-val").textContent = helperVal;
      qs("#a-super").textContent = context.assignment.supervisor || "Supervisor";
      qs("#a-target").textContent = context.assignment.target ? fmt(context.assignment.target) : "₹0";

      // Also sync Stage 1 details
      qs("#driver-name-badge").textContent = nameVal;
      qs("#driver-greeting").textContent = `Good morning, ${nameVal}`;
      qs("#a-route").textContent = routeVal;
      qs("#a-vehicle").textContent = vehicleVal;
      qs("#a-helper").textContent = context.assignment.helper || "— None —";
    }
    showBackendStage();
  }

  function stop(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function bindCapture(selector, handler) {
    const element = qs(selector);
    if (!element) return;
    element.addEventListener("click", async (event) => {
      stop(event);
      try {
        await handler(event);
      } catch (error) {
        if (typeof toast === "function") toast(error.message || "Backend sync failed");
      }
    }, true);
  }

  function completeLocalShopSave() {
    const sid = S.curShop;
    if (!sid) return;
    const activePill = qs(".pill.on");
    const status = activePill ? activePill.dataset.status : "delivered";
    const activePayment = qs(".ptab.on");
    const method = activePayment ? activePayment.dataset.method : "cash";
    const amount = parseFloat(qs("#col-amt")?.value) || 0;
    S.visits[sid] = { status, amt: amount, method };
    if (method === "cash") S.totalCash += amount;
    else if (method === "upi") S.totalUpi += amount;
    else S.totalCredit += amount;

    const row = qs(`.shop-row[data-sid="${sid}"]`);
    if (row) {
      row.classList.remove("next");
      row.classList.add(status === "delivered" ? "visited" : status === "refused" ? "refused" : "closed-s");
      row.querySelector(".shop-ic").textContent = status === "delivered" ? "✓" : status === "refused" ? "✗" : "—";
      row.querySelector(".shop-amt").textContent = amount ? fmt(amount) : "";
    }
    let foundNext = false;
    qsa(".shop-row").forEach((rowItem) => {
      rowItem.classList.remove("next");
      if (!foundNext && !S.visits[rowItem.dataset.sid]) {
        rowItem.classList.add("next");
        foundNext = true;
      }
    });
    closeDrawer();
    updProg();
    const next = qs(".shop-row.next");
    if (next) setTimeout(() => openDrawer(next.dataset.sid), 450);
  }

  function installBackendHandlers() {
    bindCapture("#btn-checkin", async () => {
      await api("/api/employee/attendance", {});
      await refreshContext();
      syncPrototypeFromBackend();
      toast("Attendance synced ✓");
    });

    bindCapture("#btn-att", async () => {
      if (!S.attDone) {
        await api("/api/employee/attendance", {});
        await refreshContext();
        syncPrototypeFromBackend();
        toast("Attendance synced ✓");
        return;
      }
      setStage(2);
    });

    bindCapture("#btn-load", async () => {
      if (qs("#btn-load")?.disabled) return;
      await api("/api/employee/load-confirm-start", { items: loadedItems() });
      await refreshContext();
      syncPrototypeFromBackend();
      toast("Load, package confirmation, and dispatch start synced ✓");
    });

    bindCapture("#btn-d-save", async () => {
      const sid = S.curShop;
      const shop = D.driver.shops.find((item) => item.id === sid);
      const activePill = qs(".pill.on");
      const activePayment = qs(".ptab.on");
      await api("/api/employee/shop-stop", {
        shop_id: sid || "",
        shop_name: shop?.name || qs("#d-name")?.textContent || "Retailer",
        status: activePill?.dataset.status || "delivered",
        payment_method: activePayment?.dataset.method || "cash",
        collection_amount: qs("#col-amt")?.value || "0",
        delivered_items: stepperItems(S.dDel || {}),
        returned_items: stepperItems(S.dRet || {}),
        return_reason: selectedTag("#ret-tags", "reason") || "other",
        problem_type: selectedTag("#prob-sec", "problem") || "",
        problem_note: qs("#prob-notes")?.value || ""
      });
      completeLocalShopSave();
      await refreshContext();
      toast("Shop stop synced to backend ✓");
    });

    bindCapture("#btn-add-expense", async () => {
      const amount = parseFloat(qs("#exp-amt-input")?.value);
      const category = qs("#exp-cat-select")?.value || "Other";
      if (!amount || amount <= 0) {
        toast("Enter valid expense amount");
        return;
      }
      await api("/api/employee/expense", { amount: String(amount), category });
      S.expenses.push({ id: `backend_exp_${Date.now()}`, cat: category, amt: amount });
      qs("#exp-amt-input").value = "";
      if (typeof renderExpensesList === "function") renderExpensesList();
      toast(`Expense synced: ${category} ₹${amount} ✓`);
    });

    bindCapture("#btn-ho", async () => {
      await api("/api/employee/handover", { reported_amount: qs("#ho-amt")?.value || "0" });
      await refreshContext();
      setStage(5);
      toast("Cash handover and dispatch end synced ✓");
    });
  }

  document.addEventListener("DOMContentLoaded", async () => {
    try {
      await refreshContext();
      syncPrototypeFromBackend();
      installBackendHandlers();
    } catch (error) {
      if (typeof toast === "function") toast(error.message || "Could not load backend context");
    }
  });
})();
