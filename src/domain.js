const crypto = require("node:crypto");

const ORG_ID = "org_demo";
const CASH_PROOF_THRESHOLD_PAISE = 200000;

function now() {
  return new Date().toISOString();
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function hashPassword(password, salt = crypto.randomBytes(12).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, expected] = stored.split(":");
  const actual = crypto.scryptSync(password, salt, 32).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

function paise(value) {
  const number = Number(String(value || "0").replace(/,/g, ""));
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.round(number * 100);
}

function quantity(value) {
  const number = Number(String(value || "0").replace(/,/g, ""));
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.round(number * 1000) / 1000;
}

function rupees(value) {
  return Math.round(Number(value || 0)) / 100;
}

function formatMoney(value) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0
  }).format(rupees(value));
}

function nextId(data, collection, prefix) {
  data.counters[collection] = (data.counters[collection] || 0) + 1;
  return `${prefix}_${String(data.counters[collection]).padStart(4, "0")}`;
}

function byId(data, collection, id) {
  return data[collection].find((item) => item.id === id);
}

function ensureDataShape(data) {
  data.counters = data.counters || {};
  for (const [collection, prefix] of Object.entries({
    products: "prod",
    stock_movements: "stock",
    delivery_stops: "stop",
    returns: "return",
    retailers: "ret"
  })) {
    data[collection] = data[collection] || [];
    data.counters[collection] = data.counters[collection] || data[collection].length || 0;
  }
  data.organization_profile = data.organization_profile || {
    organization_id: ORG_ID,
    distributor_name: data.organizations?.[0]?.name || "Demo Cadbury Distributor",
    business_notes: "",
    operating_language: "case, box, packet, piece, auto, cash handover, UPI pending, returns/quarantine",
    cash_handover_rule: "Driver submits cash handover after market work; cashier verifies before supervisor closing.",
    upi_verification_rule: "Driver records UPI as pending; office verifies manually against bank/phone records.",
    updated_at: now()
  };
  if ((data.products || []).length === 0) {
    data.products = demoProducts();
    data.counters.products = Math.max(data.counters.products || 0, data.products.length);
  }
  for (const product of data.products || []) {
    product.aliases = Array.isArray(product.aliases)
      ? product.aliases
      : String(product.aliases || "").split(",").map((alias) => alias.trim()).filter(Boolean);
    product.default_unit = product.default_unit || "case";
    product.storage_zone = product.storage_zone || "shaded";
    product.default_price = Number(product.default_price || 0);
    product.active = product.active !== false;
  }
  for (const movement of data.stock_movements || []) {
    movement.product_id = movement.product_id || null;
  }
  for (const stop of data.delivery_stops || []) {
    stop.product_id = stop.product_id || null;
    stop.retailer_id = stop.retailer_id || null;
  }
  for (const returned of data.returns || []) {
    returned.product_id = returned.product_id || null;
    returned.retailer_id = returned.retailer_id || null;
  }
  for (const collection of data.collections || []) {
    collection.retailer_id = collection.retailer_id || null;
  }
  for (const retailer of data.retailers || []) {
    retailer.aliases = Array.isArray(retailer.aliases)
      ? retailer.aliases
      : String(retailer.aliases || "").split(",").map((alias) => alias.trim()).filter(Boolean);
    retailer.active = retailer.active !== false;
  }
  for (const assignment of data.daily_assignments || []) {
    assignment.coverage_name = assignment.coverage_name || "";
    assignment.coverage_notes = assignment.coverage_notes || "";
    assignment.helper_employee_id = assignment.helper_employee_id || null;
    assignment.packages_confirmed_at = assignment.packages_confirmed_at || null;
    assignment.packages_confirmed_by = assignment.packages_confirmed_by || null;
  }
  return data;
}

function assertRole(user, roles) {
  if (!user || !roles.includes(user.role)) {
    throw new Error("You do not have permission for this action.");
  }
}

function addAudit(data, actor, action, entityType, entityId, before, after) {
  data.audit_events.push({
    id: nextId(data, "audit_events", "audit"),
    organization_id: ORG_ID,
    actor_id: actor ? actor.id : "system",
    action,
    entity_type: entityType,
    entity_id: entityId,
    before_json: before ? JSON.parse(JSON.stringify(before)) : null,
    after_json: after ? JSON.parse(JSON.stringify(after)) : null,
    created_at: now()
  });
}

function demoProducts() {
  return [
    { id: "prod_0001", organization_id: ORG_ID, name: "Cadbury Dairy Milk Silk", sku_code: "SILK-DEMO", aliases: ["Milk Silk", "Silk", "MS"], default_unit: "box", pack_size: "demo assorted box", storage_zone: "AC", default_price: 240000, active: true, created_at: now() },
    { id: "prod_0002", organization_id: ORG_ID, name: "Cadbury Dairy Milk", sku_code: "DM-DEMO", aliases: ["Dairy Milk", "DM"], default_unit: "case", pack_size: "demo case", storage_zone: "AC", default_price: 120000, active: true, created_at: now() },
    { id: "prod_0003", organization_id: ORG_ID, name: "Oreo Biscuits", sku_code: "OREO-DEMO", aliases: ["Oreo", "Biscuit"], default_unit: "case", pack_size: "demo biscuit case", storage_zone: "shaded", default_price: 90000, active: true, created_at: now() }
  ];
}

function createSeedData() {
  const passwordHash = hashPassword("demo123", "demo_seed_salt");
  const date = today();
  return {
    organizations: [{ id: ORG_ID, name: "Demo Cadbury Distributor", created_at: now() }],
    counters: {
      users: 5,
      employees: 5,
      routes: 1,
      vehicles: 1,
      daily_assignments: 2,
      products: 3,
      attendance_events: 0,
      route_sessions: 0,
      stock_movements: 0,
      delivery_stops: 0,
      collections: 0,
      returns: 0,
      cash_handovers: 0,
      expenses: 0,
      problems: 0,
      exceptions: 0,
      daily_closings: 0,
      audit_events: 0,
      retailers: 5
    },
    users: [
      { id: "user_0001", organization_id: ORG_ID, name: "Owner", login: "owner@demo.local", password_hash: passwordHash, role: "owner", employee_id: "emp_0001", active: true, created_at: now() },
      { id: "user_0002", organization_id: ORG_ID, name: "Supervisor", login: "supervisor@demo.local", password_hash: passwordHash, role: "supervisor", employee_id: "emp_0002", active: true, created_at: now() },
      { id: "user_0003", organization_id: ORG_ID, name: "Cashier", login: "cashier@demo.local", password_hash: passwordHash, role: "cashier", employee_id: "emp_0003", active: true, created_at: now() },
      { id: "user_0004", organization_id: ORG_ID, name: "Ramesh Employee", login: "employee@demo.local", password_hash: passwordHash, role: "employee", employee_id: "emp_0004", active: true, created_at: now() },
      { id: "user_0005", organization_id: ORG_ID, name: "Sanjay Salesperson", login: "salesperson@demo.local", password_hash: passwordHash, role: "employee", employee_id: "emp_0005", active: true, created_at: now() }
    ],
    employees: [
      { id: "emp_0001", organization_id: ORG_ID, name: "Owner", phone: "9876543200", role_type: "owner", status: "active", created_at: now() },
      { id: "emp_0002", organization_id: ORG_ID, name: "Supervisor", phone: "9876543220", role_type: "supervisor", status: "active", created_at: now() },
      { id: "emp_0003", organization_id: ORG_ID, name: "Cashier", phone: "9876543221", role_type: "cashier", status: "active", created_at: now() },
      { id: "emp_0004", organization_id: ORG_ID, name: "Ramesh Employee", phone: "9876543210", role_type: "driver", status: "active", created_at: now() },
      { id: "emp_0005", organization_id: ORG_ID, name: "Sanjay Salesperson", phone: "9876543215", role_type: "salesperson", status: "active", created_at: now() }
    ],
    routes: [
      { id: "route_0001", organization_id: ORG_ID, name: "Bowenpally Route", area: "Bowenpally", active: true, created_at: now() }
    ],
    vehicles: [
      { id: "vehicle_0001", organization_id: ORG_ID, name: "Auto 1", registration_number: "TS08-DEMO-001", vehicle_type: "auto", active: true, created_at: now() }
    ],
    organization_profile: {
      organization_id: ORG_ID,
      distributor_name: "Demo Cadbury Distributor",
      business_notes: "Daily operations and reconciliation layer for a Cadbury/Mondelez-style distributor.",
      operating_language: "auto, coverage, case, box, packet, piece, cash handover, UPI pending, returns/quarantine, stock difference",
      cash_handover_rule: "Driver submits cash handover after market work; cashier verifies before supervisor closing.",
      upi_verification_rule: "UPI is recorded by driver and stays pending until office verifies it manually.",
      updated_at: now()
    },
    products: demoProducts(),
    daily_assignments: [
      { id: "assign_0001", organization_id: ORG_ID, date, route_id: "route_0001", coverage_name: "Bowenpally coverage", coverage_notes: "Flexible market coverage for Auto 1.", vehicle_id: "vehicle_0001", assigned_employee_id: "emp_0004", helper_employee_id: null, supervisor_id: "emp_0002", collection_target_amount: 0, status: "planned", packages_confirmed_at: null, packages_confirmed_by: null, notes: "Seed assignment for the V1 dispatch loop.", created_at: now() },
      { id: "assign_0002", organization_id: ORG_ID, date, route_id: "route_0001", coverage_name: "Bowenpally coverage", coverage_notes: "Booking market coverage.", vehicle_id: "vehicle_0001", assigned_employee_id: "emp_0005", helper_employee_id: null, supervisor_id: "emp_0002", collection_target_amount: 50000, status: "planned", packages_confirmed_at: null, packages_confirmed_by: null, notes: "Seed salesperson assignment.", created_at: now() }
    ],
    retailers: [
      { id: "ret_0001", organization_id: ORG_ID, route_id: "route_0001", name: "Super Value Mart", address: "Bowenpally Main Rd, #12", active: true, created_at: now() },
      { id: "ret_0002", organization_id: ORG_ID, route_id: "route_0001", name: "Lakshmi Provision Store", address: "Cross Rd, Near Temple", active: true, created_at: now() },
      { id: "ret_0003", organization_id: ORG_ID, route_id: "route_0001", name: "Balaji Kirana & General", address: "Street 4, Lane 2", active: true, created_at: now() },
      { id: "ret_0004", organization_id: ORG_ID, route_id: "route_0001", name: "Sai Provision Store", address: "Market Yard, #5", active: true, created_at: now() },
      { id: "ret_0005", organization_id: ORG_ID, route_id: "route_0001", name: "Raju Sweets & Snacks", address: "Main Rd, Opp Bus Stop", active: true, created_at: now() }
    ],
    attendance_events: [],
    route_sessions: [],
    stock_movements: [],
    delivery_stops: [],
    collections: [],
    returns: [],
    cash_handovers: [],
    expenses: [],
    problems: [],
    exceptions: [],
    daily_closings: [],
    audit_events: []
  };
}

function authenticate(data, login, password) {
  let normalized = String(login || "").trim().toLowerCase();
  if (/^\d+$/.test(normalized)) {
    const employee = data.employees.find((e) => e.phone === normalized && e.status === "active");
    if (employee) {
      const matchedUser = data.users.find((u) => u.employee_id === employee.id && u.active);
      if (matchedUser) {
        normalized = matchedUser.login.toLowerCase();
      }
    }
  }
  const user = data.users.find((candidate) => candidate.login.toLowerCase() === normalized && candidate.active);
  if (!user || !verifyPassword(password, user.password_hash)) return null;
  return user;
}

function createEmployee(data, actor, input) {
  assertRole(actor, ["owner"]);
  const employee = {
    id: nextId(data, "employees", "emp"),
    organization_id: ORG_ID,
    name: String(input.name || "").trim(),
    phone: String(input.phone || "").trim(),
    role_type: input.role_type || "salesperson",
    status: "active",
    created_at: now()
  };
  if (!employee.name) throw new Error("Employee name is required.");
  data.employees.push(employee);
  addAudit(data, actor, "employee_created", "employee", employee.id, null, employee);
  return employee;
}

function createRoute(data, actor, input) {
  assertRole(actor, ["owner"]);
  const route = {
    id: nextId(data, "routes", "route"),
    organization_id: ORG_ID,
    name: String(input.name || "").trim(),
    area: String(input.area || "").trim(),
    active: true,
    created_at: now()
  };
  if (!route.name) throw new Error("Route name is required.");
  data.routes.push(route);
  addAudit(data, actor, "route_created", "route", route.id, null, route);
  return route;
}

function createVehicle(data, actor, input) {
  assertRole(actor, ["owner"]);
  const vehicle = {
    id: nextId(data, "vehicles", "vehicle"),
    organization_id: ORG_ID,
    name: String(input.name || "").trim(),
    registration_number: String(input.registration_number || "").trim(),
    vehicle_type: input.vehicle_type || "auto",
    active: true,
    created_at: now()
  };
  if (!vehicle.name) throw new Error("Vehicle name is required.");
  data.vehicles.push(vehicle);
  addAudit(data, actor, "vehicle_created", "vehicle", vehicle.id, null, vehicle);
  return vehicle;
}

function createRetailer(data, actor, input) {
  assertRole(actor, ["owner", "supervisor"]);
  const name = String(input.name || "").trim();
  const routeId = input.route_id || null;
  if (!name) throw new Error("Retailer/shop name is required.");
  if (routeId && !byId(data, "routes", routeId)) throw new Error("Route not found.");
  const normalizedName = normalizeLookup(name);
  const duplicate = (data.retailers || []).find((retailer) => {
    return retailer.active !== false
      && (!routeId || retailer.route_id === routeId)
      && normalizeLookup(retailer.name) === normalizedName;
  });
  if (duplicate) throw new Error("Retailer already exists for this route.");
  const retailer = {
    id: nextId(data, "retailers", "ret"),
    organization_id: ORG_ID,
    route_id: routeId,
    name,
    address: String(input.address || "").trim(),
    aliases: String(input.aliases || "").split(",").map((alias) => alias.trim()).filter(Boolean),
    active: true,
    created_at: now()
  };
  data.retailers.push(retailer);
  addAudit(data, actor, "retailer_created", "retailer", retailer.id, null, retailer);
  return retailer;
}

function createUser(data, actor, input) {
  assertRole(actor, ["owner"]);
  const login = String(input.login || "").trim().toLowerCase();
  if (!login) throw new Error("Login is required.");
  if (data.users.some((user) => user.login.toLowerCase() === login)) throw new Error("Login already exists.");
  const user = {
    id: nextId(data, "users", "user"),
    organization_id: ORG_ID,
    name: String(input.name || login).trim(),
    login,
    password_hash: hashPassword(input.password || "demo123"),
    role: input.role || "employee",
    employee_id: input.employee_id || null,
    active: true,
    created_at: now()
  };
  data.users.push(user);
  addAudit(data, actor, "user_created", "user", user.id, null, { ...user, password_hash: "[hidden]" });
  return user;
}

function createAssignment(data, actor, input) {
  assertRole(actor, ["owner", "supervisor"]);
  const assignment = {
    id: nextId(data, "daily_assignments", "assign"),
    organization_id: ORG_ID,
    date: input.date || today(),
    route_id: input.route_id,
    coverage_name: String(input.coverage_name || "").trim(),
    coverage_notes: String(input.coverage_notes || "").trim(),
    vehicle_id: input.vehicle_id,
    assigned_employee_id: input.assigned_employee_id,
    helper_employee_id: input.helper_employee_id || null,
    supervisor_id: input.supervisor_id || actor.employee_id,
    collection_target_amount: paise(input.collection_target_amount),
    status: "planned",
    packages_confirmed_at: null,
    packages_confirmed_by: null,
    notes: String(input.notes || "").trim(),
    created_at: now()
  };
  for (const field of ["route_id", "vehicle_id", "assigned_employee_id", "supervisor_id"]) {
    if (!assignment[field]) throw new Error(`${field} is required.`);
  }
  data.daily_assignments.push(assignment);
  addAudit(data, actor, "assignment_created", "daily_assignment", assignment.id, null, assignment);
  return assignment;
}

function productLabel(product) {
  if (!product) return "";
  return [product.name, product.pack_size].filter(Boolean).join(" - ");
}

function normalizeLookup(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function findProductByText(data, value) {
  const needle = normalizeLookup(value);
  if (!needle) return null;
  return (data.products || []).find((product) => {
    if (product.active === false) return false;
    const aliases = Array.isArray(product.aliases) ? product.aliases : [];
    return normalizeLookup(product.name) === needle
      || normalizeLookup(product.sku_code) === needle
      || aliases.some((alias) => normalizeLookup(alias) === needle);
  }) || null;
}

function resolveProductInput(data, input) {
  const product = (input.product_id ? byId(data, "products", input.product_id) : null) || findProductByText(data, input.product_description || input.name);
  const productDescription = productLabel(product) || String(input.product_description || "").trim();
  return {
    product,
    product_id: product ? product.id : null,
    product_description: productDescription,
    unit: input.unit || product?.default_unit || "case",
    value: input.value || (product ? rupees(product.default_price) : 0),
    storage_zone: input.storage_zone || product?.storage_zone || ""
  };
}

function findRetailerByText(data, value, routeId = null) {
  const needle = normalizeLookup(value);
  if (!needle) return null;
  const candidates = (data.retailers || []).filter((retailer) => {
    return retailer.active !== false && (!routeId || !retailer.route_id || retailer.route_id === routeId);
  });
  return candidates.find((retailer) => {
    const aliases = Array.isArray(retailer.aliases) ? retailer.aliases : [];
    return normalizeLookup(retailer.name) === needle || aliases.some((alias) => normalizeLookup(alias) === needle);
  }) || null;
}

function resolveRetailerInput(data, input) {
  const routeId = input.route_id || null;
  const retailer = input.retailer_id ? byId(data, "retailers", input.retailer_id) : findRetailerByText(data, input.retailer_name || input.shop_name, routeId);
  const typedName = String(input.retailer_name || input.shop_name || "Retailer").trim();
  return {
    retailer,
    retailer_id: retailer ? retailer.id : null,
    retailer_name: retailer ? retailer.name : typedName
  };
}

function updateOrganizationProfile(data, actor, input) {
  assertRole(actor, ["owner"]);
  const before = { ...(data.organization_profile || {}) };
  data.organization_profile = {
    organization_id: ORG_ID,
    distributor_name: String(input.distributor_name || "").trim() || "Demo Cadbury Distributor",
    business_notes: String(input.business_notes || "").trim(),
    operating_language: String(input.operating_language || "").trim(),
    cash_handover_rule: String(input.cash_handover_rule || "").trim(),
    upi_verification_rule: String(input.upi_verification_rule || "").trim(),
    updated_at: now()
  };
  if (data.organizations?.[0]) data.organizations[0].name = data.organization_profile.distributor_name;
  addAudit(data, actor, "organization_profile_updated", "organization_profile", ORG_ID, before, data.organization_profile);
  return data.organization_profile;
}

function createProduct(data, actor, input) {
  assertRole(actor, ["owner"]);
  const name = String(input.name || "").trim();
  if (!name) throw new Error("Product name is required.");
  const product = {
    id: nextId(data, "products", "prod"),
    organization_id: ORG_ID,
    name,
    sku_code: String(input.sku_code || "").trim(),
    aliases: String(input.aliases || "").split(",").map((alias) => alias.trim()).filter(Boolean),
    default_unit: input.default_unit || "case",
    pack_size: String(input.pack_size || "").trim(),
    storage_zone: input.storage_zone || (/silk|dairy\s+milk|chocolate|star|perk|munch|kitkat|choc|snicker/i.test(name) ? "AC" : "shaded"),
    default_price: paise(input.default_price),
    active: true,
    created_at: now()
  };
  data.products.push(product);
  addAudit(data, actor, "product_created", "product", product.id, null, product);
  return product;
}

function employeeRoleType(data, user) {
  if (!user || !user.employee_id) return null;
  return byId(data, "employees", user.employee_id)?.role_type || null;
}

function canRecordStockInward(data, actor) {
  return ["owner", "supervisor"].includes(actor.role) || employeeRoleType(data, actor) === "warehouse";
}

function assertAssignedEmployee(actor, assignment, message) {
  if (assignment.assigned_employee_id !== actor.employee_id) throw new Error(message);
}

function addStockMovement(data, actor, input) {
  const amount = quantity(input.quantity);
  if (amount <= 0) throw new Error("Stock quantity must be greater than zero.");
  const productInput = resolveProductInput(data, input);
  const movement = {
    id: nextId(data, "stock_movements", "stock"),
    organization_id: ORG_ID,
    movement_type: input.movement_type,
    assignment_id: input.assignment_id || null,
    product_id: productInput.product_id,
    product_description: productInput.product_description,
    quantity: amount,
    unit: productInput.unit,
    value: paise(productInput.value),
    source_ref: String(input.source_ref || "").trim(),
    storage_zone: productInput.storage_zone,
    actor_id: actor.id,
    notes: String(input.notes || "").trim(),
    created_at: now()
  };
  if (!movement.product_description) throw new Error("Product/package description is required.");
  data.stock_movements.push(movement);
  addAudit(data, actor, "stock_movement_recorded", "stock_movement", movement.id, null, movement);
  return movement;
}

function recordStockInward(data, actor, input) {
  if (!canRecordStockInward(data, actor)) throw new Error("You do not have permission to record stock inward.");
  const inward = addStockMovement(data, actor, {
    movement_type: "inward",
    product_id: input.product_id,
    product_description: input.product_description,
    quantity: input.quantity,
    unit: input.unit,
    value: input.value,
    source_ref: input.source_ref,
    storage_zone: input.storage_zone,
    notes: input.notes
  });
  const damagedQuantity = quantity(input.damaged_quantity);
  if (damagedQuantity > 0) {
    addStockMovement(data, actor, {
      movement_type: "damaged",
      product_id: input.product_id,
      product_description: input.product_description,
      quantity: damagedQuantity,
      unit: input.unit,
      value: input.value,
      source_ref: input.source_ref,
      storage_zone: "returns/quarantine",
      notes: "Damaged quantity recorded during stock inward."
    });
  }
  return inward;
}

function recordDispatchLoading(data, actor, input) {
  const assignment = byId(data, "daily_assignments", input.assignment_id);
  if (!assignment) throw new Error("Dispatch assignment not found.");
  if (actor.role === "employee") {
    assertAssignedEmployee(actor, assignment, "You can record loaded stock only for your assigned dispatch.");
  } else {
    assertRole(actor, ["owner", "supervisor"]);
  }
  return addStockMovement(data, actor, {
    movement_type: "loaded_to_dispatch",
    assignment_id: assignment.id,
    product_id: input.product_id,
    product_description: input.product_description,
    quantity: input.quantity,
    unit: input.unit,
    value: input.value,
    source_ref: input.source_ref,
    storage_zone: input.storage_zone,
    notes: input.notes
  });
}

function confirmPackagesTaken(data, actor, assignmentId) {
  assertRole(actor, ["employee"]);
  const assignment = byId(data, "daily_assignments", assignmentId);
  if (!assignment) throw new Error("Dispatch assignment not found.");
  assertAssignedEmployee(actor, assignment, "You can confirm packages only for your assigned dispatch.");
  const loadedItems = data.stock_movements.filter((item) => item.assignment_id === assignment.id && item.movement_type === "loaded_to_dispatch");
  if (loadedItems.length === 0) throw new Error("Record loaded stock before confirming packages taken.");
  const before = { ...assignment };
  assignment.packages_confirmed_at = now();
  assignment.packages_confirmed_by = actor.id;
  addAudit(data, actor, "packages_confirmed", "daily_assignment", assignment.id, before, assignment);
  return assignment;
}

function assignmentForUserToday(data, user) {
  if (!user || !user.employee_id) return null;
  const assignments = data.daily_assignments.filter((assignment) => assignment.date === today() && assignment.assigned_employee_id === user.employee_id);
  return assignments.slice().reverse().find((assignment) => !String(assignment.status).startsWith("closed")) || assignments.slice(-1)[0] || null;
}

function markAttendance(data, actor, input = {}) {
  assertRole(actor, ["employee", "supervisor", "owner"]);
  const employeeId = input.employee_id || actor.employee_id;
  if (actor.role === "employee" && employeeId !== actor.employee_id) throw new Error("Employee can mark only their own attendance.");
  const event = {
    id: nextId(data, "attendance_events", "att"),
    organization_id: ORG_ID,
    employee_id: employeeId,
    date: input.date || today(),
    status: input.status || "present",
    timestamp: now(),
    created_by: actor.id,
    notes: String(input.notes || "").trim()
  };
  data.attendance_events.push(event);
  addAudit(data, actor, "attendance_marked", "attendance_event", event.id, null, event);
  return event;
}

function startRoute(data, actor, assignmentId) {
  assertRole(actor, ["employee"]);
  const assignment = byId(data, "daily_assignments", assignmentId);
  if (!assignment) throw new Error("Assignment not found.");
  assertAssignedEmployee(actor, assignment, "You can start only your assigned dispatch.");
  if (!assignment.packages_confirmed_at) throw new Error("Confirm packages taken before starting dispatch.");
  if (data.route_sessions.some((session) => session.assignment_id === assignmentId && session.status === "active")) {
    throw new Error("Dispatch is already active.");
  }
  const before = { ...assignment };
  assignment.status = "active";
  const session = {
    id: nextId(data, "route_sessions", "session"),
    organization_id: ORG_ID,
    assignment_id: assignmentId,
    started_at: now(),
    ended_at: null,
    started_by: actor.id,
    ended_by: null,
    status: "active"
  };
  data.route_sessions.push(session);
  addAudit(data, actor, "dispatch_started", "daily_assignment", assignment.id, before, assignment);
  return session;
}

function endRoute(data, actor, assignmentId) {
  assertRole(actor, ["employee"]);
  const assignment = byId(data, "daily_assignments", assignmentId);
  if (!assignment) throw new Error("Assignment not found.");
  assertAssignedEmployee(actor, assignment, "You can end only your assigned dispatch.");
  const session = data.route_sessions.find((candidate) => candidate.assignment_id === assignmentId && candidate.status === "active");
  if (!session) throw new Error("No active dispatch session found.");
  const before = { ...assignment };
  session.status = "ended";
  session.ended_at = now();
  session.ended_by = actor.id;
  assignment.status = "ended";
  addAudit(data, actor, "dispatch_ended", "daily_assignment", assignment.id, before, assignment);
  return session;
}

function recordDeliveryStop(data, actor, input) {
  assertRole(actor, ["employee"]);
  const assignment = byId(data, "daily_assignments", input.assignment_id);
  if (!assignment) throw new Error("Dispatch assignment not found.");
  assertAssignedEmployee(actor, assignment, "You can record deliveries only for your assigned dispatch.");
  const retailerInput = resolveRetailerInput(data, { ...input, route_id: assignment.route_id });
  const productInput = resolveProductInput(data, input);
  const stop = {
    id: nextId(data, "delivery_stops", "stop"),
    organization_id: ORG_ID,
    assignment_id: assignment.id,
    employee_id: actor.employee_id,
    retailer_id: retailerInput.retailer_id,
    retailer_name: retailerInput.retailer_name,
    delivery_status: input.delivery_status || "delivered",
    product_id: productInput.product_id,
    product_description: productInput.product_description,
    packages_delivered_count: quantity(input.packages_delivered_count),
    unit: productInput.unit,
    delivered_value: paise(input.delivered_value || productInput.value),
    notes: String(input.notes || "").trim(),
    created_at: now()
  };
  if (!stop.retailer_name) throw new Error("Retailer/shop name is required.");
  data.delivery_stops.push(stop);
  addAudit(data, actor, "delivery_stop_recorded", "delivery_stop", stop.id, null, stop);
  if (stop.product_description && stop.packages_delivered_count > 0 && ["delivered", "partially_delivered"].includes(stop.delivery_status)) {
    addStockMovement(data, actor, {
      movement_type: "delivered_to_shop",
      assignment_id: assignment.id,
      product_id: stop.product_id,
      product_description: stop.product_description,
      quantity: stop.packages_delivered_count,
      unit: stop.unit,
      value: stop.delivered_value,
      source_ref: stop.id,
      notes: `Delivery stop: ${stop.retailer_name}`
    });
  }
  return stop;
}

function collectionStatus(paymentMethod) {
  if (paymentMethod === "cash") return "cash_pending_handover";
  if (paymentMethod === "upi") return "upi_pending_verification";
  if (paymentMethod === "cheque") return "cheque_pending";
  return "credit_recorded";
}

function recordCollection(data, actor, input) {
  assertRole(actor, ["employee"]);
  const assignment = byId(data, "daily_assignments", input.assignment_id);
  if (!assignment) throw new Error("Assignment not found.");
  assertAssignedEmployee(actor, assignment, "You can record collections only for your assigned dispatch.");
  const amount = paise(input.amount);
  if (amount <= 0) throw new Error("Collection amount must be greater than zero.");
  const paymentMethod = input.payment_method || "cash";
  const retailerInput = resolveRetailerInput(data, { ...input, route_id: assignment.route_id });
  const collection = {
    id: nextId(data, "collections", "coll"),
    organization_id: ORG_ID,
    assignment_id: assignment.id,
    employee_id: actor.employee_id,
    retailer_id: retailerInput.retailer_id,
    retailer_name: retailerInput.retailer_name,
    amount,
    payment_method: paymentMethod,
    status: collectionStatus(paymentMethod),
    proof_file_id: null,
    proof_note: String(input.proof_note || "").trim(),
    notes: String(input.notes || "").trim(),
    created_at: now()
  };
  data.collections.push(collection);
  addAudit(data, actor, "collection_recorded", "collection", collection.id, null, collection);
  return collection;
}

function recordReturn(data, actor, input) {
  assertRole(actor, ["employee"]);
  const assignment = byId(data, "daily_assignments", input.assignment_id);
  if (!assignment) throw new Error("Dispatch assignment not found.");
  assertAssignedEmployee(actor, assignment, "You can record returns only for your assigned dispatch.");
  const retailerInput = resolveRetailerInput(data, { ...input, route_id: assignment.route_id });
  const productInput = resolveProductInput(data, input);
  const returned = {
    id: nextId(data, "returns", "return"),
    organization_id: ORG_ID,
    assignment_id: assignment.id,
    employee_id: actor.employee_id,
    retailer_id: retailerInput.retailer_id,
    retailer_name: retailerInput.retailer_name,
    product_id: productInput.product_id,
    product_description: productInput.product_description,
    quantity: quantity(input.quantity),
    unit: productInput.unit,
    reason: input.reason || "other",
    status: "reported",
    proof_file_id: null,
    proof_note: String(input.proof_note || "").trim(),
    notes: String(input.notes || "").trim(),
    created_at: now()
  };
  if (!returned.product_description) throw new Error("Returned product/package description is required.");
  if (returned.quantity <= 0) throw new Error("Returned quantity must be greater than zero.");
  data.returns.push(returned);
  addAudit(data, actor, "return_recorded", "return", returned.id, null, returned);
  addStockMovement(data, actor, {
    movement_type: "returned_from_shop",
    assignment_id: assignment.id,
    product_id: returned.product_id,
    product_description: returned.product_description,
    quantity: returned.quantity,
    unit: returned.unit,
    source_ref: returned.id,
    notes: `Return from ${returned.retailer_name}: ${returned.reason}`
  });
  return returned;
}

function positiveItems(items) {
  return Array.isArray(items)
    ? items.filter((item) => quantity(item.quantity) > 0)
    : [];
}

function recordShopStop(data, actor, input) {
  assertRole(actor, ["employee"]);
  const assignment = byId(data, "daily_assignments", input.assignment_id);
  if (!assignment) throw new Error("Dispatch assignment not found.");
  assertAssignedEmployee(actor, assignment, "You can record shop stops only for your assigned dispatch.");

  const retailerInput = resolveRetailerInput(data, { ...input, route_id: assignment.route_id });
  const retailerName = retailerInput.retailer_name;
  const retailerId = retailerInput.retailer_id;
  if (!retailerName) throw new Error("Retailer/shop name is required.");

  const deliveryStatus = input.delivery_status || "delivered";
  const deliveredItems = positiveItems(input.delivered_items);
  const returnedItems = positiveItems(input.returned_items);
  const records = {
    delivery_stops: [],
    collections: [],
    returns: [],
    problems: []
  };

  if (deliveredItems.length === 0) {
    records.delivery_stops.push(recordDeliveryStop(data, actor, {
      assignment_id: assignment.id,
      retailer_id: retailerId,
      retailer_name: retailerName,
      delivery_status: deliveryStatus,
      notes: input.notes
    }));
  } else {
    for (const item of deliveredItems) {
      records.delivery_stops.push(recordDeliveryStop(data, actor, {
        assignment_id: assignment.id,
        retailer_id: retailerId,
        retailer_name: retailerName,
        delivery_status: deliveryStatus,
        product_id: item.product_id,
        product_description: item.name || item.product_description,
        packages_delivered_count: item.quantity,
        unit: item.unit || "case",
        delivered_value: item.value,
        notes: input.notes
      }));
    }
  }

  if (paise(input.collection_amount || input.amount) > 0) {
    records.collections.push(recordCollection(data, actor, {
      assignment_id: assignment.id,
      retailer_id: retailerId,
      retailer_name: retailerName,
      amount: input.collection_amount || input.amount,
      payment_method: input.payment_method || "cash",
      proof_note: input.proof_note,
      notes: input.notes
    }));
  }

  for (const item of returnedItems) {
    records.returns.push(recordReturn(data, actor, {
      assignment_id: assignment.id,
      retailer_id: retailerId,
      retailer_name: retailerName,
      product_id: item.product_id,
      product_description: item.name || item.product_description,
      quantity: item.quantity,
      unit: item.unit || "case",
      reason: input.return_reason || input.reason || "other",
      proof_note: input.proof_note,
      notes: input.notes
    }));
  }

  if (String(input.problem_type || input.problem_note || "").trim()) {
    records.problems.push(reportProblem(data, actor, {
      assignment_id: assignment.id,
      retailer_id: retailerId,
      retailer_name: retailerName,
      problem_type: input.problem_type || "other",
      title: input.problem_title || `${retailerName} problem`,
      description: input.problem_note || input.description || "Reported from shop stop"
    }));
  }

  addAudit(data, actor, "shop_stop_recorded", "daily_assignment", assignment.id, null, {
    retailer_name: retailerName,
    delivery_status: deliveryStatus,
    delivery_stop_ids: records.delivery_stops.map((item) => item.id),
    collection_ids: records.collections.map((item) => item.id),
    return_ids: records.returns.map((item) => item.id),
    problem_ids: records.problems.map((item) => item.id)
  });

  return records;
}

function updateReturn(data, actor, input) {
  assertRole(actor, ["owner", "supervisor"]);
  const returned = byId(data, "returns", input.return_id);
  if (!returned) throw new Error("Return not found.");
  const before = { ...returned };
  returned.status = input.status || "received_by_office";
  returned.notes = input.notes ? `${returned.notes ? `${returned.notes}\n` : ""}${String(input.notes).trim()}` : returned.notes;
  addAudit(data, actor, "return_updated", "return", returned.id, before, returned);
  return returned;
}

function submitCashHandover(data, actor, input) {
  assertRole(actor, ["employee"]);
  const assignment = byId(data, "daily_assignments", input.assignment_id);
  if (!assignment) throw new Error("Assignment not found.");
  assertAssignedEmployee(actor, assignment, "You can hand over cash only for your assigned dispatch.");
  const handover = {
    id: nextId(data, "cash_handovers", "cash"),
    organization_id: ORG_ID,
    assignment_id: assignment.id,
    employee_id: actor.employee_id,
    cashier_id: null,
    reported_amount: paise(input.reported_amount),
    received_amount: null,
    difference_amount: null,
    status: "submitted",
    notes: String(input.notes || "").trim(),
    created_at: now(),
    verified_at: null
  };
  data.cash_handovers.push(handover);
  addAudit(data, actor, "cash_handover_submitted", "cash_handover", handover.id, null, handover);
  return handover;
}

function expectedCashForAssignment(data, assignmentId) {
  return data.collections
    .filter((collection) => collection.assignment_id === assignmentId && collection.payment_method === "cash" && collection.status !== "voided")
    .reduce((sum, collection) => sum + collection.amount, 0);
}

function verifiedCashForAssignment(data, assignmentId) {
  return data.cash_handovers
    .filter((handover) => handover.assignment_id === assignmentId && handover.status.startsWith("verified") && handover.received_amount !== null)
    .reduce((sum, handover) => sum + handover.received_amount, 0);
}

function verifyCashHandover(data, actor, input) {
  assertRole(actor, ["cashier", "owner", "supervisor"]);
  const handover = byId(data, "cash_handovers", input.handover_id);
  if (!handover) throw new Error("Cash handover not found.");
  if (actor.employee_id && actor.employee_id === handover.employee_id && actor.role !== "owner") {
    throw new Error("Cashier cannot verify their own handover.");
  }
  const before = { ...handover };
  const received = paise(input.received_amount);
  const expected = expectedCashForAssignment(data, handover.assignment_id);
  const difference = expected - received;
  handover.cashier_id = actor.employee_id;
  handover.received_amount = received;
  handover.difference_amount = difference;
  handover.status = difference === 0 ? "verified_matched" : "verified_difference";
  handover.verified_at = now();
  if (difference === 0) {
    data.collections
      .filter((collection) => collection.assignment_id === handover.assignment_id && collection.payment_method === "cash")
      .forEach((collection) => {
        collection.status = "cash_verified";
      });
  } else {
    createException(data, actor, {
      assignment_id: handover.assignment_id,
      exception_type: "cash_difference",
      severity: "high",
      title: "Cash difference found",
      description: `Expected ${formatMoney(expected)} cash, cashier received ${formatMoney(received)}.`,
      amount: Math.abs(difference)
    });
  }
  addAudit(data, actor, "cash_handover_verified", "cash_handover", handover.id, before, handover);
  return handover;
}

function recordExpense(data, actor, input) {
  assertRole(actor, ["employee"]);
  const assignment = byId(data, "daily_assignments", input.assignment_id);
  if (!assignment) throw new Error("Assignment not found.");
  assertAssignedEmployee(actor, assignment, "You can record expenses only for your assigned dispatch.");
  const amount = paise(input.amount);
  if (amount <= 0) throw new Error("Expense amount must be greater than zero.");
  const hasProof = Boolean(String(input.proof_note || "").trim());
  const expense = {
    id: nextId(data, "expenses", "exp"),
    organization_id: ORG_ID,
    assignment_id: assignment.id,
    employee_id: actor.employee_id,
    vehicle_id: input.vehicle_id || assignment.vehicle_id,
    category: String(input.category || "route_expense").trim(),
    amount,
    status: amount > CASH_PROOF_THRESHOLD_PAISE && !hasProof ? "needs_review" : "submitted",
    proof_file_id: null,
    proof_note: String(input.proof_note || "").trim(),
    notes: String(input.notes || "").trim(),
    created_at: now(),
    approved_by: null,
    approved_at: null
  };
  data.expenses.push(expense);
  addAudit(data, actor, "expense_recorded", "expense", expense.id, null, expense);
  return expense;
}

function quantityMap(movements) {
  const totals = {};
  for (const movement of movements) {
    const unit = movement.unit || "unit";
    totals[unit] = Math.round(((totals[unit] || 0) + quantity(movement.quantity)) * 1000) / 1000;
  }
  return totals;
}

function subtractQuantityMaps(left, ...rightMaps) {
  const result = { ...left };
  for (const map of rightMaps) {
    for (const [unit, amount] of Object.entries(map)) {
      result[unit] = Math.round(((result[unit] || 0) - amount) * 1000) / 1000;
    }
  }
  for (const [unit, amount] of Object.entries(result)) {
    if (Object.is(amount, -0) || Math.abs(amount) < 0.0001) result[unit] = 0;
  }
  return result;
}

function quantityMapHasDifference(map) {
  return Object.values(map).some((amount) => Math.abs(amount) > 0.0001);
}

function stockSummaryForAssignment(data, assignmentId) {
  const movements = data.stock_movements.filter((item) => item.assignment_id === assignmentId);
  const loaded = quantityMap(movements.filter((item) => item.movement_type === "loaded_to_dispatch"));
  const delivered = quantityMap(movements.filter((item) => item.movement_type === "delivered_to_shop"));
  const returned = quantityMap(movements.filter((item) => item.movement_type === "returned_from_shop"));
  const difference = subtractQuantityMaps(loaded, delivered, returned);
  return {
    loaded,
    delivered,
    returned,
    difference,
    hasDifference: quantityMapHasDifference(difference)
  };
}

function reviewExpense(data, actor, input) {
  assertRole(actor, ["owner", "supervisor"]);
  const expense = byId(data, "expenses", input.expense_id);
  if (!expense) throw new Error("Expense not found.");
  const before = { ...expense };
  expense.status = input.status || "approved";
  expense.approved_by = actor.id;
  expense.approved_at = now();
  addAudit(data, actor, "expense_reviewed", "expense", expense.id, before, expense);
  return expense;
}

function reportProblem(data, actor, input) {
  assertRole(actor, ["employee", "supervisor", "owner"]);
  const problem = {
    id: nextId(data, "problems", "prob"),
    organization_id: ORG_ID,
    assignment_id: input.assignment_id || null,
    employee_id: actor.employee_id,
    retailer_id: input.retailer_id || null,
    retailer_name: String(input.retailer_name || "").trim(),
    problem_type: input.problem_type || "other",
    title: String(input.title || input.problem_type || "Problem").trim(),
    description: String(input.description || "").trim(),
    amount_affected: paise(input.amount_affected),
    status: "open",
    proof_file_id: null,
    proof_note: String(input.proof_note || "").trim(),
    assigned_to: null,
    created_at: now(),
    resolved_at: null
  };
  data.problems.push(problem);
  addAudit(data, actor, "problem_reported", "problem", problem.id, null, problem);
  return problem;
}

function updateProblem(data, actor, input) {
  assertRole(actor, ["owner", "supervisor"]);
  const problem = byId(data, "problems", input.problem_id);
  if (!problem) throw new Error("Problem not found.");
  const before = { ...problem };
  problem.status = input.status || "resolved";
  problem.assigned_to = input.assigned_to || problem.assigned_to;
  if (["resolved", "closed"].includes(problem.status)) problem.resolved_at = now();
  addAudit(data, actor, "problem_updated", "problem", problem.id, before, problem);
  return problem;
}

function createException(data, actor, input) {
  const exception = {
    id: nextId(data, "exceptions", "exc"),
    organization_id: ORG_ID,
    assignment_id: input.assignment_id || null,
    exception_type: input.exception_type || "manual",
    severity: input.severity || "medium",
    title: String(input.title || "Exception").trim(),
    description: String(input.description || "").trim(),
    amount: Number(input.amount || 0),
    status: "open",
    owner_id: null,
    created_at: now(),
    resolved_at: null,
    resolution_note: null
  };
  data.exceptions.push(exception);
  addAudit(data, actor, "exception_created", "exception", exception.id, null, exception);
  return exception;
}

function resolveException(data, actor, input) {
  assertRole(actor, ["owner", "supervisor"]);
  const exception = byId(data, "exceptions", input.exception_id);
  if (!exception) throw new Error("Exception not found.");
  const before = { ...exception };
  exception.status = "resolved";
  exception.owner_id = actor.id;
  exception.resolved_at = now();
  exception.resolution_note = String(input.resolution_note || "Resolved").trim();
  addAudit(data, actor, "exception_resolved", "exception", exception.id, before, exception);
  return exception;
}

function assignmentSummary(data, assignmentId) {
  const stock = stockSummaryForAssignment(data, assignmentId);
  const deliveryStops = data.delivery_stops.filter((item) => item.assignment_id === assignmentId);
  const returns = data.returns.filter((item) => item.assignment_id === assignmentId);
  const collections = data.collections.filter((item) => item.assignment_id === assignmentId && item.status !== "voided");
  const expenses = data.expenses.filter((item) => item.assignment_id === assignmentId);
  const problems = data.problems.filter((item) => item.assignment_id === assignmentId);
  const exceptions = data.exceptions.filter((item) => item.assignment_id === assignmentId);
  const cashReported = collections.filter((item) => item.payment_method === "cash").reduce((sum, item) => sum + item.amount, 0);
  const cashVerified = verifiedCashForAssignment(data, assignmentId);
  const upiPending = collections.filter((item) => item.payment_method === "upi").reduce((sum, item) => sum + item.amount, 0);
  const chequePending = collections.filter((item) => item.payment_method === "cheque").reduce((sum, item) => sum + item.amount, 0);
  const creditRecorded = collections.filter((item) => item.payment_method === "credit").reduce((sum, item) => sum + item.amount, 0);
  const expenseSubmitted = expenses.reduce((sum, item) => sum + item.amount, 0);
  const expenseApproved = expenses.filter((item) => item.status === "approved").reduce((sum, item) => sum + item.amount, 0);
  const expensePending = expenses.filter((item) => ["submitted", "needs_review"].includes(item.status)).reduce((sum, item) => sum + item.amount, 0);
  const openProblems = problems.filter((item) => ["open", "assigned"].includes(item.status));
  const openExceptions = exceptions.filter((item) => ["open", "assigned", "under_review"].includes(item.status));
  const pendingHandovers = data.cash_handovers.filter((item) => item.assignment_id === assignmentId && item.status === "submitted");
  const pendingReturns = returns.filter((item) => item.status === "reported");
  const cashMismatch = openExceptions
    .filter((item) => item.exception_type === "cash_difference")
    .reduce((sum, item) => sum + Math.abs(item.amount || 0), 0);
  return {
    collectionsReported: collections.reduce((sum, item) => sum + item.amount, 0),
    cashReported,
    cashVerified,
    cashPending: Math.max(cashReported - cashVerified, 0),
    upiPending,
    chequePending,
    creditRecorded,
    expenseSubmitted,
    expenseApproved,
    expensePending,
    openProblems: openProblems.length,
    openExceptions: openExceptions.length,
    cashMismatch,
    pendingHandovers: pendingHandovers.length,
    deliveryStops: deliveryStops.length,
    returnsReported: returns.length,
    pendingReturns: pendingReturns.length,
    stock,
    canCloseClean: cashMismatch === 0
      && pendingHandovers.length === 0
      && openExceptions.filter((item) => item.severity === "high").length === 0
      && cashReported === cashVerified
      && upiPending === 0
      && chequePending === 0
      && expensePending === 0
      && openProblems.length === 0
      && pendingReturns.length === 0
      && !stock.hasDifference
  };
}

function closeRoute(data, actor, input) {
  assertRole(actor, ["owner", "supervisor"]);
  const assignment = byId(data, "daily_assignments", input.assignment_id);
  if (!assignment) throw new Error("Assignment not found.");
  if (assignment.status.startsWith("closed")) throw new Error("Dispatch is already closed.");
  if (assignment.status !== "ended") throw new Error("Dispatch must be ended before supervisor closing.");
  const summary = assignmentSummary(data, assignment.id);
  const requested = input.close_type || "pending";
  if (requested === "clean" && !summary.canCloseClean) {
    throw new Error("Dispatch cannot close clean because money, stock, returns, or exception checks are not clean.");
  }
  if (requested === "exception" && summary.stock.hasDifference) {
    const alreadyOpen = data.exceptions.some((item) => item.assignment_id === assignment.id && item.exception_type === "stock_difference" && item.status === "open");
    if (!alreadyOpen) {
      createException(data, actor, {
        assignment_id: assignment.id,
        exception_type: "stock_difference",
        severity: "high",
        title: "Stock difference at dispatch closing",
        description: "Loaded stock does not match delivered plus returned stock.",
        amount: 0
      });
    }
  }
  const before = { ...assignment };
  const status = requested === "clean" ? "closed_clean" : requested === "exception" ? "closed_exception" : "closed_pending";
  assignment.status = status;
  const closing = {
    id: nextId(data, "daily_closings", "close"),
    organization_id: ORG_ID,
    assignment_id: assignment.id,
    closed_by: actor.id,
    status,
    summary_json: summary,
    notes: String(input.notes || "").trim(),
    created_at: now()
  };
  data.daily_closings.push(closing);
  addAudit(data, actor, "dispatch_closed", "daily_assignment", assignment.id, before, assignment);
  return closing;
}

function retailersForRoute(data, routeId) {
  return (data.retailers || []).filter((retailer) => retailer.route_id === routeId && retailer.active !== false);
}

function retailersForAssignment(data, assignment) {
  if (!assignment) return [];
  return retailersForRoute(data, assignment.route_id);
}

function dashboardMetrics(data, date = today()) {
  const assignments = data.daily_assignments.filter((item) => item.date === date);
  const assignmentIds = new Set(assignments.map((item) => item.id));
  const attendance = data.attendance_events.filter((item) => item.date === date);
  const collections = data.collections.filter((item) => assignmentIds.has(item.assignment_id));
  const handovers = data.cash_handovers.filter((item) => assignmentIds.has(item.assignment_id));
  const expenses = data.expenses.filter((item) => assignmentIds.has(item.assignment_id));
  const stockMovements = data.stock_movements.filter((item) => !item.assignment_id || assignmentIds.has(item.assignment_id));
  const deliveryStops = data.delivery_stops.filter((item) => assignmentIds.has(item.assignment_id));
  const returns = data.returns.filter((item) => assignmentIds.has(item.assignment_id));
  const problems = data.problems.filter((item) => !item.assignment_id || assignmentIds.has(item.assignment_id));
  const exceptions = data.exceptions.filter((item) => !item.assignment_id || assignmentIds.has(item.assignment_id));
  const cashReported = collections.filter((item) => item.payment_method === "cash").reduce((sum, item) => sum + item.amount, 0);
  const cashVerified = handovers.filter((item) => item.status.startsWith("verified") && item.received_amount !== null).reduce((sum, item) => sum + item.received_amount, 0);
  return {
    employeesPresent: attendance.filter((item) => ["present", "late"].includes(item.status)).length,
    employeesLate: attendance.filter((item) => item.status === "late").length,
    routesPlanned: assignments.length,
    routesActive: assignments.filter((item) => item.status === "active").length,
    routesClosed: assignments.filter((item) => item.status.startsWith("closed")).length,
    routesWithException: assignments.filter((item) => item.status === "closed_exception").length,
    routesNotClosed: data.daily_assignments.filter((item) => item.date <= date && ["active", "ended", "planned"].includes(item.status)).length,
    stockInward: quantityMap(stockMovements.filter((item) => item.movement_type === "inward" && item.created_at.slice(0, 10) === date)),
    stockLoaded: quantityMap(stockMovements.filter((item) => item.movement_type === "loaded_to_dispatch")),
    stockDelivered: quantityMap(stockMovements.filter((item) => item.movement_type === "delivered_to_shop")),
    stockReturned: quantityMap(stockMovements.filter((item) => item.movement_type === "returned_from_shop")),
    stockDifference: subtractQuantityMaps(
      quantityMap(stockMovements.filter((item) => item.movement_type === "loaded_to_dispatch")),
      quantityMap(stockMovements.filter((item) => item.movement_type === "delivered_to_shop")),
      quantityMap(stockMovements.filter((item) => item.movement_type === "returned_from_shop"))
    ),
    deliveryStops: deliveryStops.length,
    returnsReported: returns.length,
    pendingReturns: returns.filter((item) => item.status === "reported").length,
    collectionsReported: collections.reduce((sum, item) => sum + item.amount, 0),
    cashReported,
    cashVerified,
    cashPending: Math.max(cashReported - cashVerified, 0),
    upiPending: collections.filter((item) => item.payment_method === "upi").reduce((sum, item) => sum + item.amount, 0),
    chequePending: collections.filter((item) => item.payment_method === "cheque").reduce((sum, item) => sum + item.amount, 0),
    expensesSubmitted: expenses.reduce((sum, item) => sum + item.amount, 0),
    expensesApproved: expenses.filter((item) => item.status === "approved").reduce((sum, item) => sum + item.amount, 0),
    expensesPending: expenses.filter((item) => ["submitted", "needs_review"].includes(item.status)).reduce((sum, item) => sum + item.amount, 0),
    openProblems: problems.filter((item) => ["open", "assigned"].includes(item.status)).length,
    openExceptions: exceptions.filter((item) => ["open", "assigned", "under_review"].includes(item.status)).length,
    cashMismatchAmount: exceptions.filter((item) => item.exception_type === "cash_difference" && item.status === "open").reduce((sum, item) => sum + Math.abs(item.amount || 0), 0)
  };
}

module.exports = {
  ORG_ID,
  today,
  now,
  paise,
  quantity,
  rupees,
  formatMoney,
  createSeedData,
  authenticate,
  createEmployee,
  createRoute,
  createVehicle,
  createRetailer,
  createUser,
  updateOrganizationProfile,
  createProduct,
  createAssignment,
  assignmentForUserToday,
  recordStockInward,
  recordDispatchLoading,
  confirmPackagesTaken,
  markAttendance,
  startRoute,
  endRoute,
  recordDeliveryStop,
  recordCollection,
  recordReturn,
  recordShopStop,
  updateReturn,
  submitCashHandover,
  verifyCashHandover,
  expectedCashForAssignment,
  verifiedCashForAssignment,
  recordExpense,
  reviewExpense,
  reportProblem,
  updateProblem,
  resolveException,
  stockSummaryForAssignment,
  assignmentSummary,
  closeRoute,
  dashboardMetrics,
  retailersForRoute,
  retailersForAssignment,
  ensureDataShape,
  assertRole,
  byId
};
