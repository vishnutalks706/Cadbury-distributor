(function () {
  const qs = (selector) => document.querySelector(selector);
  const qsa = (selector) => Array.from(document.querySelectorAll(selector));
  let backendContext = null;
  let lastCreatedEmployeeId = "";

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
    const contentType = response.headers.get("content-type") || "";
    const payload = contentType.includes("application/json") ? await response.json() : { ok: false, error: await response.text() };
    if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
    if (!payload.ok) throw new Error(payload.error || "Backend action failed");
    if (payload.context) backendContext = payload.context;
    return payload;
  }

  async function refreshContext() {
    const payload = await api("/api/owner/context");
    backendContext = payload.context;
    applyBackendDataToPrototype();
    if (typeof initOwner === "function") initOwner();
    return backendContext;
  }

  function applyBackendDataToPrototype() {
    const context = backendContext;
    if (!context) return;

    if (context.user) {
      S.currentUser = { name: context.user.name, role: "owner" };
      S.role = "owner";
    }

    if (context.employees) {
      D.owner.employees = context.employees;
    }
    if (context.routes) {
      D.owner.routes = context.routes;
    }
    if (context.vehicles) {
      D.owner.vehicles = context.vehicles;
    }
    if (context.products) {
      D.owner.products = (context.products || []).map(p => ({ ...p, zone: p.storage_zone || p.zone || "shaded" }));
    }
    if (context.actions) {
      D.owner.actions = context.actions;
    }
    if (context.dispatches) {
      D.supervisor.dispatches = context.dispatches;
    }

    // Let's also sync cashier pending/verified context for KPI count calculations
    // on the owner dashboard
    D.cashier.pending = context.cashierPending || [];
    D.cashier.verified = context.cashierVerified || [];
    refreshEmployeeOptions();
  }

  function refreshEmployeeOptions() {
    const select = qs("#su-employee");
    if (!select || !backendContext?.employees) return;
    const currentValue = select.value;
    select.replaceChildren();
    for (const employee of backendContext.employees) {
      const option = document.createElement("option");
      option.value = employee.id;
      option.textContent = `${employee.name} (${employee.role_type || employee.role || "employee"})`;
      select.append(option);
    }
    const preferred = lastCreatedEmployeeId || currentValue;
    if (preferred && backendContext.employees.some((employee) => employee.id === preferred)) {
      select.value = preferred;
    }
  }

  function userRoleForEmployeeRole(role) {
    if (["driver", "salesperson", "warehouse"].includes(role)) return "employee";
    if (["owner", "supervisor", "cashier", "employee"].includes(role)) return role;
    return "employee";
  }

  function employeeRoleMatchesUserRole(employee, userRole) {
    const employeeRole = employee?.role_type || employee?.role || "";
    if (userRole === "employee") return ["driver", "salesperson", "warehouse", "employee"].includes(employeeRole);
    return employeeRole === userRole;
  }

  function resolveLinkedEmployeeId(name, role, selectedId) {
    const employees = backendContext?.employees || [];
    const selected = employees.find((employee) => employee.id === selectedId);
    if (selected && employeeRoleMatchesUserRole(selected, role)) return selected.id;
    const normalizedName = String(name || "").trim().toLowerCase();
    const match = employees.find((employee) => (
      String(employee.name || "").trim().toLowerCase() === normalizedName
      && employeeRoleMatchesUserRole(employee, role)
    ));
    return match?.id || selectedId || "";
  }

  function notify(message, type) {
    if (typeof toast === "function") {
      toast(message, type);
    } else {
      window.alert(message);
    }
  }

  async function createEmployee(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const name = qs('#se-name').value.trim();
    const phone = qs('#se-phone').value.trim();
    const role = qs('#se-role').value;

    if (!name) {
      notify('Enter employee name', 'error');
      return;
    }

    try {
      const payload = await api("/api/owner/setup/employees", { name, phone, role });
      lastCreatedEmployeeId = payload.result?.id || "";
      qs('#se-name').value = '';
      qs('#se-phone').value = '';
      const loginName = qs('#su-name');
      const loginRole = qs('#su-role');
      if (loginName && !loginName.value.trim()) loginName.value = name;
      if (loginRole) loginRole.value = userRoleForEmployeeRole(role);
      applyBackendDataToPrototype();
      if (typeof initOwner === "function") initOwner();
      refreshEmployeeOptions();
      notify(`Employee created: ${name} (${role})`);
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function createUser(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const name = qs('#su-name').value.trim();
    const login = qs('#su-login').value.trim();
    const password = qs('#su-password').value;
    const role = qs('#su-role').value;
    const employee_id = resolveLinkedEmployeeId(name, role, qs('#su-employee').value);
    const button = e.currentTarget;

    if (!name || !login || !password) {
      notify('Enter name, email, and password', 'error');
      return;
    }

    try {
      button.disabled = true;
      button.textContent = "Creating...";
      await api("/api/owner/setup/users", { name, login, password, role, employee_id });
      qs('#su-name').value = '';
      qs('#su-login').value = '';
      qs('#su-password').value = '';
      lastCreatedEmployeeId = "";
      applyBackendDataToPrototype();
      if (typeof initOwner === "function") initOwner();
      notify(`Login created: ${login}`);
    } catch (err) {
      notify(err.message, "error");
    } finally {
      button.disabled = false;
      button.textContent = "Create Login";
    }
  }

  async function createRoute(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const name = qs('#sr-name').value.trim();
    const area = qs('#sr-area').value.trim();

    if (!name) {
      notify('Enter route name', 'error');
      return;
    }

    try {
      await api("/api/owner/setup/routes", { name, area });
      qs('#sr-name').value = '';
      qs('#sr-area').value = '';
      applyBackendDataToPrototype();
      if (typeof initOwner === "function") initOwner();
      notify(`Route created: ${name}`);
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function createVehicle(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const name = qs('#sv-name').value.trim();
    const reg = qs('#sv-reg').value.trim();
    const type = qs('#sv-type').value;

    if (!name) {
      notify('Enter vehicle name', 'error');
      return;
    }

    try {
      await api("/api/owner/setup/vehicles", { name, reg, type });
      qs('#sv-name').value = '';
      qs('#sv-reg').value = '';
      applyBackendDataToPrototype();
      if (typeof initOwner === "function") initOwner();
      notify(`Vehicle created: ${name}`);
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function createProduct(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const name = qs('#sp-name').value.trim();
    const unit = qs('#sp-unit').value;
    const price = parseFloat(qs('#sp-price').value) || 0;

    if (!name) {
      notify('Enter product name', 'error');
      return;
    }

    try {
      await api("/api/owner/setup/products", { name, unit, price });
      qs('#sp-name').value = '';
      qs('#sp-price').value = '';
      applyBackendDataToPrototype();
      if (typeof initOwner === "function") initOwner();
      notify(`Product created: ${name}`);
    } catch (err) {
      notify(err.message, "error");
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    // Intercept Employee Creation
    const empBtn = qs('#btn-create-emp');
    if (empBtn) {
      const newBtn = empBtn.cloneNode(true);
      empBtn.parentNode.replaceChild(newBtn, empBtn);
      newBtn.addEventListener("click", createEmployee);
    }

    const userBtn = qs('#btn-create-user');
    if (userBtn) {
      const newBtn = userBtn.cloneNode(true);
      userBtn.parentNode.replaceChild(newBtn, userBtn);
      newBtn.addEventListener("click", createUser);
    }

    // Intercept Route Creation
    const routeBtn = qs('#btn-create-route');
    if (routeBtn) {
      const newBtn = routeBtn.cloneNode(true);
      routeBtn.parentNode.replaceChild(newBtn, routeBtn);
      newBtn.addEventListener("click", createRoute);
    }

    // Intercept Vehicle Creation
    const vehicleBtn = qs('#btn-create-vehicle');
    if (vehicleBtn) {
      const newBtn = vehicleBtn.cloneNode(true);
      vehicleBtn.parentNode.replaceChild(newBtn, vehicleBtn);
      newBtn.addEventListener("click", createVehicle);
    }

    // Intercept Product Creation
    const productBtn = qs('#btn-create-product');
    if (productBtn) {
      const newBtn = productBtn.cloneNode(true);
      productBtn.parentNode.replaceChild(newBtn, productBtn);
      newBtn.addEventListener("click", createProduct);
    }

    refreshContext().catch(err => console.error("Error loading owner context:", err));
  });
})();
