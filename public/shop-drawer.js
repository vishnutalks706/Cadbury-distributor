(function () {
  const qs = (selector) => document.querySelector(selector);
  const qsa = (selector) => Array.from(document.querySelectorAll(selector));

  let currentRetailerId = null;
  let currentRetailerName = "";
  let products = [];
  let retailers = [];
  let assignmentId = "";

  function init() {
    const productsScript = qs("#drawer-products");
    const retailersScript = qs("#drawer-retailers");
    const assignmentScript = qs("#drawer-assignment");
    if (productsScript) {
      try { products = JSON.parse(productsScript.textContent); } catch { products = []; }
    }
    if (retailersScript) {
      try { retailers = JSON.parse(retailersScript.textContent); } catch { retailers = []; }
    }
    if (assignmentScript) {
      try { assignmentId = JSON.parse(assignmentScript.textContent).id; } catch { assignmentId = ""; }
    }

    bindShopRows();
    bindDrawerControls();
    bindEndRouteButton();
  }

  function bindShopRows() {
    qsa(".shop-row").forEach((row) => {
      row.addEventListener("click", () => {
        const id = row.dataset.retailerId;
        const name = row.dataset.retailerName;
        openDrawer(id, name);
      });
    });
  }

  function openDrawer(retailerId, retailerName) {
    currentRetailerId = retailerId;
    currentRetailerName = retailerName;
    const retailer = retailers.find((r) => r.id === retailerId) || {};
    qs("#d-name").textContent = retailerName || "Shop";
    qs("#d-addr").textContent = retailer.address || "";
    qs("#d-badge").textContent = "Pending";

    resetDrawerState();

    qs("#d-overlay").classList.add("on");
    qs("#shop-drawer").classList.add("open");
  }

  function closeDrawer() {
    qs("#d-overlay").classList.remove("on");
    qs("#shop-drawer").classList.remove("open");
    currentRetailerId = null;
    currentRetailerName = "";
  }

  function resetDrawerState() {
    qsa(".pill").forEach((p) => p.classList.toggle("on", p.dataset.status === "delivered"));
    qsa(".ptab").forEach((t) => t.classList.toggle("on", t.dataset.method === "cash"));
    qsa(".stp-val").forEach((v) => { v.dataset.qty = "0"; v.textContent = "0"; });
    qsa(".tag").forEach((t) => t.classList.remove("on"));
    qs("#col-amt").value = "";
    qs("#prob-notes").value = "";
    qs("#ret-sec").classList.remove("expanded");
    qs("#prob-sec").classList.remove("expanded");
    toggleDeliverySection();
  }

  function bindDrawerControls() {
    qs("#btn-d-cancel").addEventListener("click", closeDrawer);
    qs("#d-overlay").addEventListener("click", closeDrawer);

    qsa(".pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        qsa(".pill").forEach((p) => p.classList.remove("on"));
        pill.classList.add("on");
        toggleDeliverySection();
      });
    });

    qsa(".ptab").forEach((tab) => {
      tab.addEventListener("click", () => {
        qsa(".ptab").forEach((t) => t.classList.remove("on"));
        tab.classList.add("on");
        const method = tab.dataset.method;
        qs("#pay-hint").textContent = method === "upi" ? "(pending verification)" : method === "credit" ? "(not collected — recorded only)" : "";
      });
    });

    document.addEventListener("click", (e) => {
      const btn = e.target.closest(".stp-btn");
      if (!btn) return;
      const row = btn.closest(".stp-row");
      const valEl = row.querySelector(".stp-val");
      let qty = parseInt(valEl.dataset.qty || "0", 10);
      if (btn.classList.contains("stp-p")) qty += 1;
      else qty = Math.max(0, qty - 1);
      valEl.dataset.qty = String(qty);
      valEl.textContent = String(qty);
    });

    qs("#ret-tog").addEventListener("click", () => qs("#ret-sec").classList.toggle("expanded"));
    qs("#prob-tog").addEventListener("click", () => qs("#prob-sec").classList.toggle("expanded"));

    qsa(".tag").forEach((tag) => {
      tag.addEventListener("click", () => {
        const siblings = tag.parentElement.querySelectorAll(".tag");
        siblings.forEach((s) => s.classList.remove("on"));
        tag.classList.add("on");
      });
    });

    qs("#btn-d-save").addEventListener("click", saveShopStop);

    // Drawer drag-to-close
    const grab = qs("#d-grab");
    const drawer = qs("#shop-drawer");
    if (grab && drawer) {
      let startY = 0;
      let currentY = 0;
      let dragging = false;
      grab.addEventListener("touchstart", (e) => {
        startY = e.touches[0].clientY;
        dragging = true;
        drawer.style.transition = "none";
      }, { passive: true });
      document.addEventListener("touchmove", (e) => {
        if (!dragging) return;
        currentY = e.touches[0].clientY;
        const delta = Math.max(0, currentY - startY);
        drawer.style.transform = `translateY(${delta}px)`;
      }, { passive: true });
      document.addEventListener("touchend", () => {
        if (!dragging) return;
        dragging = false;
        drawer.style.transition = "";
        const delta = currentY - startY;
        if (delta > drawer.offsetHeight * 0.35) {
          closeDrawer();
        } else {
          drawer.style.transform = "";
        }
      }, { passive: true });
    }
  }

  function toggleDeliverySection() {
    const activePill = qs(".pill.on");
    const delivered = activePill && activePill.dataset.status === "delivered";
    qs("#del-sec").style.display = delivered ? "" : "none";
    qs("#col-sec").style.display = delivered ? "" : "none";
  }

  function stepperItems(containerId) {
    const rows = qsa(`#${containerId} .stp-row`);
    return rows.map((row) => {
      const qty = parseInt(row.querySelector(".stp-val").dataset.qty || "0", 10);
      if (qty <= 0) return null;
      return {
        product_id: row.dataset.productId || undefined,
        name: row.dataset.productName,
        quantity: qty,
        unit: row.dataset.unit || "case"
      };
    }).filter(Boolean);
  }

  function selectedReason() {
    const selected = qs("#ret-tags .tag.on");
    return selected ? selected.dataset.reason : "other";
  }

  function selectedProblem() {
    const selected = qs("#prob-body .tag.on");
    return selected ? selected.dataset.problem : "";
  }

  function formBody(values) {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
      body.set(key, typeof value === "string" ? value : JSON.stringify(value));
    }
    return body;
  }

  async function saveShopStop() {
    if (!currentRetailerId || !assignmentId) return;
    const activePill = qs(".pill.on");
    const activeTab = qs(".ptab.on");
    const payload = {
      retailer_id: currentRetailerId,
      shop_name: currentRetailerName,
      status: activePill ? activePill.dataset.status : "delivered",
      payment_method: activeTab ? activeTab.dataset.method : "cash",
      collection_amount: qs("#col-amt").value || "0",
      delivered_items: stepperItems("del-items"),
      returned_items: stepperItems("ret-items"),
      return_reason: selectedReason(),
      problem_type: selectedProblem(),
      problem_note: qs("#prob-notes").value || ""
    };

    try {
      const response = await fetch("/api/employee/shop-stop", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: formBody(payload)
      });
      const result = await response.json();
      if (!result.ok) throw new Error(result.error || "Save failed");
      window.location.reload();
    } catch (error) {
      alert(error.message || "Could not save shop stop");
    }
  }

  function bindEndRouteButton() {
    const btn = qs("#btn-end-route");
    if (!btn) return;
    btn.addEventListener("click", () => {
      const s3 = qs("#drv-s3");
      const s4 = qs("#drv-s4");
      if (s3 && s4) {
        s3.classList.remove("active");
        s4.classList.add("active");
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
