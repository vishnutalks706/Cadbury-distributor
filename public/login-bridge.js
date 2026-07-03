(function () {
  const routeByRole = {
    driver: "/employee",
    salesperson: "/employee",
    cashier: "/cashier",
    supervisor: "/supervisor",
    owner: "/dashboard"
  };

  const routeByTabId = {
    "tab-field-companion": "/employee",
    "tab-dashboard": "/dashboard",
    "tab-assignments": "/assignments",
    "tab-cashier": "/cashier",
    "tab-supervisor": "/supervisor",
    "tab-setup": "/setup"
  };

  const routeByPhone = {
    "9876543210": "/employee",
    "9876543215": "/employee",
    "9876543221": "/cashier",
    "9876543220": "/supervisor",
    "9876543200": "/dashboard",
    // Database seed phone numbers
    "9000000004": "/employee",
    "9000000003": "/cashier",
    "9000000002": "/supervisor",
    "9000000001": "/dashboard",
    // Database seed emails
    "employee@demo.local": "/employee",
    "cashier@demo.local": "/cashier",
    "supervisor@demo.local": "/supervisor",
    "owner@demo.local": "/dashboard",
    // Roles
    "driver": "/employee",
    "salesperson": "/employee",
    "employee": "/employee",
    "cashier": "/cashier",
    "supervisor": "/supervisor",
    "owner": "/dashboard"
  };

  function qs(selector) {
    return document.querySelector(selector);
  }

  function qsa(selector) {
    return Array.from(document.querySelectorAll(selector));
  }

  function showError(message) {
    const error = qs("#login-error");
    if (!error) return;
    error.textContent = message;
    error.style.display = "block";
  }


  document.addEventListener("DOMContentLoaded", () => {
    qsa(".role-tab").forEach((tab) => {
      tab.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        qsa(".role-tab").forEach((item) => item.classList.remove("active"));
        tab.classList.add("active");
      }, true);
    });
  });

  document.addEventListener("click", (event) => {
    const navTab = event.target && event.target.closest(".nav-tab");
    if (navTab && routeByTabId[navTab.id]) {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.location.href = routeByTabId[navTab.id];
      return;
    }

    const demo = event.target && event.target.closest(".demo-pill-btn");
    if (demo) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const phone = String(demo.dataset.phone || "").trim().toLowerCase();
      const phoneInput = qs("#login-phone");
      const passInput = qs("#login-pass");
      const error = qs("#login-error");
      if (phoneInput) phoneInput.value = phone;
      if (passInput) passInput.value = "demo123";
      if (error) error.style.display = "none";
      
      const form = qs("#login-form");
      if (form) {
        form.submit();
      }
      return;
    }
  }, true);
})();
