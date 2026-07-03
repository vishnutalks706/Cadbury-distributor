const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
process.env.DEMO_MODE = "true";
const domain = require("../src/domain");
const { handle } = require("../src/server");
const store = require("../src/store");

function mockReq(method, url, headers = {}, body = "") {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: "localhost:3000", ...headers };
  setTimeout(() => {
    if (body) req.emit("data", Buffer.from(body));
    req.emit("end");
  }, 0);
  return req;
}

function mockRes() {
  const res = {};
  res.headers = {};
  res.statusCode = null;
  res.body = null;
  res.writeHead = (status, headers) => {
    res.statusCode = status;
    Object.assign(res.headers, headers);
  };
  res.end = (body) => { res.body = body; };
  return res;
}

async function request(method, url, headers = {}, body = "") {
  const nextHeaders = { ...headers };
  if (method !== "GET") {
    nextHeaders.origin = nextHeaders.origin || "http://localhost:3000";
    const csrf = csrfFromCookie(nextHeaders.cookie || "");
    if (csrf && !nextHeaders["x-csrf-token"] && !String(body).includes("csrf_token=")) {
      nextHeaders["x-csrf-token"] = csrf;
    }
  }
  const req = mockReq(method, url, nextHeaders, body);
  const res = mockRes();
  await handle(req, res);
  return res;
}

function cookieFromLogin(res) {
  const setCookie = res.headers["Set-Cookie"];
  if (!setCookie) return "";
  const arr = Array.isArray(setCookie) ? setCookie : [setCookie];
  return arr.map(c => c.split(";")[0].trim()).join("; ");
}

function csrfFromCookie(cookie = "") {
  const match = String(cookie).match(/(?:^|;\s*)csrf_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

function users(data) {
  return {
    owner: data.users.find((user) => user.role === "owner"),
    supervisor: data.users.find((user) => user.role === "supervisor"),
    cashier: data.users.find((user) => user.role === "cashier"),
    employee: data.users.find((user) => user.role === "employee")
  };
}

test("happy path closes pending because UPI and problem remain open", () => {
  const data = domain.createSeedData();
  const { supervisor, cashier, employee } = users(data);
  const assignment = data.daily_assignments[0];

  domain.recordStockInward(data, supervisor, {
    product_description: "Cadbury mixed cases",
    quantity: "50",
    unit: "case",
    storage_zone: "shaded",
    source_ref: "CH-001"
  });
  domain.markAttendance(data, employee);
  domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_description: "Cadbury mixed cases",
    quantity: "20",
    unit: "case"
  });
  domain.confirmPackagesTaken(data, employee, assignment.id);
  domain.startRoute(data, employee, assignment.id);
  for (let index = 1; index <= 5; index += 1) {
    domain.recordDeliveryStop(data, employee, {
      assignment_id: assignment.id,
      retailer_name: `Retailer ${index}`,
      delivery_status: "delivered",
      product_description: "Cadbury mixed cases",
      packages_delivered_count: "3",
      unit: "case"
    });
  }
  domain.recordCollection(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Sri Lakshmi Store",
    amount: "12000",
    payment_method: "cash"
  });
  domain.recordCollection(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Medchal Bakery",
    amount: "5000",
    payment_method: "upi"
  });
  domain.recordCollection(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Credit Shop",
    amount: "3000",
    payment_method: "credit"
  });
  domain.recordReturn(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Retailer 5",
    product_description: "Cadbury mixed cases",
    quantity: "5",
    unit: "case",
    reason: "shop_rejected"
  });
  domain.recordExpense(data, employee, {
    assignment_id: assignment.id,
    category: "diesel",
    amount: "1500"
  });
  domain.reportProblem(data, employee, {
    assignment_id: assignment.id,
    problem_type: "retailer_dispute",
    title: "Retailer dispute"
  });
  domain.submitCashHandover(data, employee, {
    assignment_id: assignment.id,
    reported_amount: "12000"
  });
  domain.verifyCashHandover(data, cashier, {
    handover_id: data.cash_handovers[0].id,
    received_amount: "12000"
  });
  domain.endRoute(data, employee, assignment.id);
  assert.throws(() => domain.closeRoute(data, supervisor, {
    assignment_id: assignment.id,
    close_type: "clean"
  }), /cannot close clean/i);
  domain.closeRoute(data, supervisor, {
    assignment_id: assignment.id,
    close_type: "pending"
  });

  const dashboard = domain.dashboardMetrics(data);
  assert.equal(dashboard.cashVerified, 1200000);
  assert.equal(dashboard.upiPending, 500000);
  assert.equal(dashboard.expensesSubmitted, 150000);
  assert.equal(dashboard.openProblems, 1);
  assert.equal(dashboard.deliveryStops, 5);
  assert.equal(dashboard.returnsReported, 1);
  assert.equal(dashboard.stockInward.case, 50);
  assert.equal(dashboard.stockLoaded.case, 20);
  assert.equal(dashboard.stockDelivered.case, 15);
  assert.equal(dashboard.stockReturned.case, 5);
  assert.equal(dashboard.stockDifference.case, 0);
  assert.equal(data.daily_assignments[0].status, "closed_pending");
});

test("cash mismatch creates exception and blocks clean close", () => {
  const data = domain.createSeedData();
  const { supervisor, cashier, employee } = users(data);
  const assignment = data.daily_assignments[0];

  domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_description: "Cadbury cash dispatch case",
    quantity: "1",
    unit: "case"
  });
  domain.confirmPackagesTaken(data, employee, assignment.id);
  domain.startRoute(data, employee, assignment.id);
  domain.recordDeliveryStop(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Cash Retailer",
    delivery_status: "delivered",
    product_description: "Cadbury cash dispatch case",
    packages_delivered_count: "1",
    unit: "case"
  });
  domain.recordCollection(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Cash Retailer",
    amount: "12000",
    payment_method: "cash"
  });
  domain.submitCashHandover(data, employee, {
    assignment_id: assignment.id,
    reported_amount: "12000"
  });
  domain.verifyCashHandover(data, cashier, {
    handover_id: data.cash_handovers[0].id,
    received_amount: "10000"
  });
  domain.endRoute(data, employee, assignment.id);

  assert.equal(data.exceptions.length, 1);
  assert.equal(data.exceptions[0].exception_type, "cash_difference");
  assert.equal(data.exceptions[0].amount, 200000);
  assert.throws(() => domain.closeRoute(data, supervisor, {
    assignment_id: assignment.id,
    close_type: "clean"
  }), /cannot close clean/i);

  domain.closeRoute(data, supervisor, {
    assignment_id: assignment.id,
    close_type: "exception"
  });
  assert.equal(data.daily_assignments[0].status, "closed_exception");
});

test("role permissions protect setup and cash verification", () => {
  const data = domain.createSeedData();
  const { employee, cashier, owner, supervisor } = users(data);

  assert.throws(() => domain.createRoute(data, employee, { name: "Bad Route" }), /permission/i);
  assert.throws(() => domain.createVehicle(data, cashier, { name: "Bad Vehicle" }), /permission/i);

  const assignment = data.daily_assignments[0];
  domain.recordCollection(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Cash Retailer",
    amount: "1000",
    payment_method: "cash"
  });
  const handover = domain.submitCashHandover(data, employee, {
    assignment_id: assignment.id,
    reported_amount: "1000"
  });
  assert.throws(() => domain.verifyCashHandover(data, employee, {
    handover_id: handover.id,
    received_amount: "1000"
  }), /permission/i);

  assert.doesNotThrow(() => domain.verifyCashHandover(data, supervisor, {
    handover_id: handover.id,
    received_amount: "1000"
  }));

  assert.doesNotThrow(() => domain.createRoute(data, owner, { name: "Owner Route" }));
});

test("product catalog fills stock defaults without replacing manual fallback", () => {
  const data = domain.createSeedData();
  const { owner, supervisor, employee } = users(data);
  const assignment = data.daily_assignments[0];

  const product = domain.createProduct(data, owner, {
    name: "Cadbury Milk Silk 60",
    sku_code: "SILK-60",
    aliases: "Milk Silk, Silk",
    default_unit: "box",
    pack_size: "24 box",
    storage_zone: "AC",
    default_price: "2400"
  });

  const inward = domain.recordStockInward(data, supervisor, {
    product_id: product.id,
    quantity: "10"
  });
  assert.equal(inward.product_id, product.id);
  assert.equal(inward.product_description, "Cadbury Milk Silk 60 - 24 box");
  assert.equal(inward.unit, "box");
  assert.equal(inward.storage_zone, "AC");
  assert.equal(inward.value, 240000);

  const loaded = domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_id: product.id,
    quantity: "3"
  });
  assert.equal(loaded.product_id, product.id);
  assert.equal(loaded.unit, "box");

  const manual = domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_description: "Loose promo mixed bag",
    quantity: "1",
    unit: "packet"
  });
  assert.equal(manual.product_id, null);
  assert.equal(manual.product_description, "Loose promo mixed bag");
  assert.equal(manual.unit, "packet");
});

test("product input resolves by name alias and sku when product id is missing", () => {
  const data = domain.createSeedData();
  const { owner, supervisor, employee } = users(data);
  const assignment = data.daily_assignments[0];

  const product = domain.createProduct(data, owner, {
    name: "Cadbury Silk Roast Almond",
    sku_code: "SILK-RA",
    aliases: "Silk Almond, Roast Almond Silk",
    default_unit: "box",
    pack_size: "12 box",
    storage_zone: "AC",
    default_price: "1800"
  });

  const inward = domain.recordStockInward(data, supervisor, {
    product_description: "silk almond",
    quantity: "4"
  });
  const loaded = domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_description: "SILK-RA",
    quantity: "2"
  });
  const manual = domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_description: "Unknown promo pouch",
    quantity: "1",
    unit: "packet"
  });

  assert.equal(inward.product_id, product.id);
  assert.equal(inward.unit, "box");
  assert.equal(inward.storage_zone, "AC");
  assert.equal(loaded.product_id, product.id);
  assert.equal(loaded.product_description, "Cadbury Silk Roast Almond - 12 box");
  assert.equal(manual.product_id, null);
});

test("retailer setup and shop stop resolve retailer identity", () => {
  const data = domain.createSeedData();
  const { owner, employee } = users(data);
  const assignment = data.daily_assignments[0];
  const retailer = domain.createRetailer(data, owner, {
    route_id: assignment.route_id,
    name: "Lucky Store",
    address: "Market road",
    aliases: "Lucky Kirana, Lucky Stores"
  });

  domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_description: "Cadbury mixed case",
    quantity: "10",
    unit: "case"
  });
  domain.confirmPackagesTaken(data, employee, assignment.id);
  domain.startRoute(data, employee, assignment.id);

  domain.recordShopStop(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "lucky kirana",
    delivery_status: "delivered",
    delivered_items: [{ name: "Cadbury mixed case", quantity: "1", unit: "case" }],
    collection_amount: "100",
    payment_method: "cash"
  });

  assert.equal(data.delivery_stops[0].retailer_id, retailer.id);
  assert.equal(data.delivery_stops[0].retailer_name, "Lucky Store");
  assert.equal(data.collections[0].retailer_id, retailer.id);
  assert.equal(data.collections[0].retailer_name, "Lucky Store");
});

test("shop stop problem keeps retailer linkage for supervisor context", () => {
  const data = domain.createSeedData();
  const { owner, employee } = users(data);
  const assignment = data.daily_assignments[0];
  const retailer = domain.createRetailer(data, owner, {
    route_id: assignment.route_id,
    name: "Problem Shop"
  });

  domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_description: "Cadbury mixed case",
    quantity: "1",
    unit: "case"
  });
  domain.confirmPackagesTaken(data, employee, assignment.id);
  domain.startRoute(data, employee, assignment.id);
  domain.recordShopStop(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Problem Shop",
    delivery_status: "rejected",
    problem_type: "retailer_dispute",
    problem_note: "Refused delivery."
  });

  assert.equal(data.problems[0].retailer_id, retailer.id);
  assert.equal(data.problems[0].retailer_name, "Problem Shop");
  assert.equal(data.problems[0].title, "Problem Shop problem");
});

test("product context carries through core dispatch flow and reconciliation", () => {
  const data = domain.createSeedData();
  const { supervisor, cashier, employee } = users(data);
  const assignment = data.daily_assignments[0];
  const product = data.products.find((item) => item.name.includes("Silk"));

  domain.recordStockInward(data, supervisor, {
    product_id: product.id,
    quantity: "10"
  });
  domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_id: product.id,
    quantity: "5"
  });
  domain.confirmPackagesTaken(data, employee, assignment.id);
  domain.startRoute(data, employee, assignment.id);
  domain.recordDeliveryStop(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Sri Lakshmi Store",
    delivery_status: "delivered",
    product_id: product.id,
    packages_delivered_count: "3"
  });
  domain.recordReturn(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Sri Lakshmi Store",
    product_id: product.id,
    quantity: "2",
    reason: "shop_rejected"
  });
  domain.recordCollection(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Sri Lakshmi Store",
    amount: "7200",
    payment_method: "cash"
  });
  const handover = domain.submitCashHandover(data, employee, {
    assignment_id: assignment.id,
    reported_amount: "7200"
  });
  domain.verifyCashHandover(data, cashier, {
    handover_id: handover.id,
    received_amount: "7200"
  });
  domain.updateReturn(data, supervisor, {
    return_id: data.returns[0].id,
    status: "received_by_office"
  });
  domain.endRoute(data, employee, assignment.id);
  domain.closeRoute(data, supervisor, {
    assignment_id: assignment.id,
    close_type: "clean"
  });

  assert.equal(data.stock_movements[0].product_id, product.id);
  assert.equal(data.delivery_stops[0].product_id, product.id);
  assert.equal(data.returns[0].product_id, product.id);
  assert.equal(data.daily_assignments[0].status, "closed_clean");

  const summary = domain.assignmentSummary(data, assignment.id);
  assert.equal(summary.stock.loaded.box, 5);
  assert.equal(summary.stock.delivered.box, 3);
  assert.equal(summary.stock.returned.box, 2);
  assert.equal(summary.stock.difference.box, 0);
  assert.equal(summary.cashVerified, 720000);
  assert.equal(summary.canCloseClean, true);
});

test("composite shop stop saves delivery payment return problem and synced summaries", () => {
  const data = domain.createSeedData();
  const { employee } = users(data);
  const assignment = data.daily_assignments[0];

  domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_description: "Cadbury mixed case",
    quantity: "10",
    unit: "case"
  });
  domain.confirmPackagesTaken(data, employee, assignment.id);
  domain.startRoute(data, employee, assignment.id);

  const result = domain.recordShopStop(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Super Value Mart",
    delivery_status: "delivered",
    delivered_items: [{ name: "Cadbury mixed case", quantity: "3", unit: "case" }],
    collection_amount: "1200",
    payment_method: "cash",
    returned_items: [{ name: "Cadbury mixed case", quantity: "1", unit: "case" }],
    return_reason: "damaged",
    problem_type: "retailer_dispute",
    problem_note: "Shop claims one case was damaged."
  });

  assert.equal(result.delivery_stops.length, 1);
  assert.equal(result.collections.length, 1);
  assert.equal(result.returns.length, 1);
  assert.equal(result.problems.length, 1);
  assert.equal(data.delivery_stops[0].retailer_name, "Super Value Mart");
  assert.equal(data.collections[0].amount, 120000);
  assert.equal(data.collections[0].status, "cash_pending_handover");
  assert.equal(data.returns[0].status, "reported");
  assert.equal(data.problems[0].status, "open");
  assert.ok(data.audit_events.some((event) => event.action === "shop_stop_recorded"));

  const summary = domain.assignmentSummary(data, assignment.id);
  assert.equal(summary.deliveryStops, 1);
  assert.equal(summary.cashReported, 120000);
  assert.equal(summary.cashPending, 120000);
  assert.equal(summary.pendingReturns, 1);
  assert.equal(summary.openProblems, 1);
  assert.equal(summary.stock.delivered.case, 3);
  assert.equal(summary.stock.returned.case, 1);
  assert.equal(summary.stock.difference.case, 6);

  const dashboard = domain.dashboardMetrics(data);
  assert.equal(dashboard.deliveryStops, 1);
  assert.equal(dashboard.cashReported, 120000);
  assert.equal(dashboard.cashPending, 120000);
  assert.equal(dashboard.pendingReturns, 1);
  assert.equal(dashboard.openProblems, 1);
  assert.equal(dashboard.stockDelivered.case, 3);
  assert.equal(dashboard.stockReturned.case, 1);
});

test("owner can update company operating context", () => {
  const data = domain.createSeedData();
  const { owner } = users(data);

  domain.updateOrganizationProfile(data, owner, {
    distributor_name: "Sri Sai Mondelez Distributor",
    business_notes: "Three autos, evening reconciliation.",
    operating_language: "peti means case, Silk means Milk Silk",
    cash_handover_rule: "Cashier verifies every evening.",
    upi_verification_rule: "Office checks bank statement."
  });

  assert.equal(data.organization_profile.distributor_name, "Sri Sai Mondelez Distributor");
  assert.match(data.organization_profile.operating_language, /peti/);
  assert.equal(data.organizations[0].name, "Sri Sai Mondelez Distributor");
});

test("critical actions write audit events", () => {
  const data = domain.createSeedData();
  const { supervisor, cashier, employee } = users(data);
  const assignment = data.daily_assignments[0];

  domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_description: "Audit test case",
    quantity: "1",
    unit: "case"
  });
  domain.confirmPackagesTaken(data, employee, assignment.id);
  domain.startRoute(data, employee, assignment.id);
  domain.recordDeliveryStop(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Cash Retailer",
    delivery_status: "delivered",
    product_description: "Audit test case",
    packages_delivered_count: "1",
    unit: "case"
  });
  domain.recordCollection(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Cash Retailer",
    amount: "1000",
    payment_method: "cash"
  });
  const expense = domain.recordExpense(data, employee, {
    assignment_id: assignment.id,
    category: "diesel",
    amount: "100"
  });
  const handover = domain.submitCashHandover(data, employee, {
    assignment_id: assignment.id,
    reported_amount: "1000"
  });
  domain.verifyCashHandover(data, cashier, {
    handover_id: handover.id,
    received_amount: "1000"
  });
  domain.reviewExpense(data, supervisor, {
    expense_id: expense.id,
    status: "approved"
  });
  domain.endRoute(data, employee, assignment.id);
  domain.closeRoute(data, supervisor, {
    assignment_id: assignment.id,
    close_type: "clean"
  });

  const actions = data.audit_events.map((event) => event.action);
  assert.ok(actions.includes("cash_handover_verified"));
  assert.ok(actions.includes("expense_reviewed"));
  assert.ok(actions.includes("dispatch_closed"));
});

test("stock difference is visible and blocks clean dispatch closing", () => {
  const data = domain.createSeedData();
  const { supervisor, employee } = users(data);
  const assignment = data.daily_assignments[0];

  domain.recordDispatchLoading(data, employee, {
    assignment_id: assignment.id,
    product_description: "Difference test case",
    quantity: "10",
    unit: "case"
  });
  domain.confirmPackagesTaken(data, employee, assignment.id);
  domain.startRoute(data, employee, assignment.id);
  domain.recordDeliveryStop(data, employee, {
    assignment_id: assignment.id,
    retailer_name: "Short Delivery Retailer",
    delivery_status: "delivered",
    product_description: "Difference test case",
    packages_delivered_count: "7",
    unit: "case"
  });
  domain.endRoute(data, employee, assignment.id);

  const summary = domain.assignmentSummary(data, assignment.id);
  assert.equal(summary.stock.loaded.case, 10);
  assert.equal(summary.stock.delivered.case, 7);
  assert.equal(summary.stock.difference.case, 3);
  assert.throws(() => domain.closeRoute(data, supervisor, {
    assignment_id: assignment.id,
    close_type: "clean"
  }), /cannot close clean/i);

  domain.closeRoute(data, supervisor, {
    assignment_id: assignment.id,
    close_type: "exception"
  });
  assert.equal(data.exceptions[0].exception_type, "stock_difference");
});

test("Stage 1: approved driver prototype loads bridge and backend actions update state", async () => {
  store.reset();

  // Login as employee
  const loginRes = await request("POST", "/login", {}, "login=employee@demo.local&password=demo123");
  assert.equal(loginRes.statusCode, 303);
  assert.ok(loginRes.headers.Location.includes("/employee"));
  const cookie = cookieFromLogin(loginRes);

  // GET /employee serves the approved prototype plus the backend bridge.
  const initialRes = await request("GET", "/employee", { cookie });
  assert.equal(initialRes.statusCode, 200);
  const initialBody = String(initialRes.body);
  assert.ok(initialBody.includes("Field Companion"));
  assert.ok(initialBody.includes("/ui-prototype/styles.css"));
  assert.ok(initialBody.includes("/ui-prototype/app.js"));
  assert.ok(initialBody.includes("/employee-bridge.js"));
  assert.ok(initialBody.includes("Welcome"));
  assert.ok(initialBody.includes("Check In & Start Day"));

  // Mark attendance
  const attendanceRes = await request("POST", "/employee/attendance", { cookie }, "assignment_id=assign_0001");
  assert.equal(attendanceRes.statusCode, 303);
  assert.ok(attendanceRes.headers.Location.startsWith("/employee"));

  // Backend context now has attendance; the bridge applies this to the
  // approved prototype at runtime.
  const afterAttendance = await request("GET", "/api/employee/context", { cookie });
  const afterAttendancePayload = JSON.parse(String(afterAttendance.body));
  assert.equal(afterAttendancePayload.ok, true);
  assert.ok(afterAttendancePayload.context.attendance);

  // Supervisor loads stock
  const supervisorLogin = await request("POST", "/login", {}, "login=supervisor@demo.local&password=demo123");
  const supervisorCookie = cookieFromLogin(supervisorLogin);
  const loadRes = await request("POST", "/employee/loading", { cookie: supervisorCookie }, "assignment_id=assign_0001&product_description=Cadbury+mixed+case&quantity=10&unit=case");
  assert.equal(loadRes.statusCode, 303);

  // Driver bridge can now read loaded stock from backend context.
  const afterLoad = await request("GET", "/api/employee/context", { cookie });
  const afterLoadPayload = JSON.parse(String(afterLoad.body));
  assert.equal(afterLoadPayload.context.loadedItems.length, 1);
  assert.equal(afterLoadPayload.context.loadedItems[0].name, "Cadbury mixed case");

  // Confirm load & start
  const confirmStartRes = await request("POST", "/employee/confirm-start", { cookie }, "assignment_id=assign_0001");
  assert.equal(confirmStartRes.statusCode, 303);

  // After start, backend context tells the bridge to show route stage.
  const afterStart = await request("GET", "/api/employee/context", { cookie });
  const afterStartPayload = JSON.parse(String(afterStart.body));
  assert.equal(afterStartPayload.context.assignment.status, "active");

  // Record a cash collection using the existing collection form
  const collectionRes = await request("POST", "/employee/collection", { cookie }, "assignment_id=assign_0001&retailer_name=Cash+Shop&amount=1200&payment_method=cash");
  assert.equal(collectionRes.statusCode, 303);

  // Hand over cash and end dispatch in one action
  const handoverRes = await request("POST", "/employee/handover-end", { cookie }, "assignment_id=assign_0001&reported_amount=1200");
  assert.equal(handoverRes.statusCode, 303);

  // Driver backend context has waiting-for-cashier handover state.
  const afterHandover = await request("GET", "/api/employee/context", { cookie });
  const afterHandoverPayload = JSON.parse(String(afterHandover.body));
  assert.equal(afterHandoverPayload.context.assignment.status, "ended");
  assert.equal(afterHandoverPayload.context.handover.status, "submitted");

  // Cashier route serves the approved prototype. Backend store has the pending
  // handover for the later cashier bridge stage.
  const cashierLogin = await request("POST", "/login", {}, "login=cashier@demo.local&password=demo123");
  const cashierCookie = cookieFromLogin(cashierLogin);
  const cashierRes = await request("GET", "/cashier", { cookie: cashierCookie });
  const cashierBody = String(cashierRes.body);
  assert.ok(cashierBody.includes("Cash Verification"));
  assert.equal(store.load().cash_handovers.some((item) => item.status === "submitted"), true);

  // Owner metrics still reconcile from persisted records.
  const metrics = domain.dashboardMetrics(store.load());
  assert.equal(metrics.cashReported, 120000);
});

test("Stage 2: shop drawer save-next persists composite stop and syncs across roles", async () => {
  store.reset();

  // Login as employee and walk to route stage
  const employeeLogin = await request("POST", "/login", {}, "login=employee@demo.local&password=demo123");
  const employeeCookie = cookieFromLogin(employeeLogin);
  await request("POST", "/employee/attendance", { cookie: employeeCookie }, "assignment_id=assign_0001");

  const supervisorLogin = await request("POST", "/login", {}, "login=supervisor@demo.local&password=demo123");
  const supervisorCookie = cookieFromLogin(supervisorLogin);
  await request("POST", "/employee/loading", { cookie: supervisorCookie }, "assignment_id=assign_0001&product_description=Cadbury+mixed+case&quantity=10&unit=case");

  await request("POST", "/employee/confirm-start", { cookie: employeeCookie }, "assignment_id=assign_0001");

  // Record a composite shop stop via the drawer API
  const shopStopRes = await request("POST", "/api/employee/shop-stop", { cookie: employeeCookie }, new URLSearchParams({
    retailer_id: "ret_0001",
    shop_name: "Super Value Mart",
    status: "delivered",
    payment_method: "cash",
    collection_amount: "1200",
    delivered_items: JSON.stringify([{ name: "Cadbury mixed case", quantity: "3", unit: "case" }]),
    returned_items: JSON.stringify([{ name: "Cadbury mixed case", quantity: "1", unit: "case" }]),
    return_reason: "damaged",
    problem_type: "retailer_dispute",
    problem_note: "Shop claims one case was damaged."
  }).toString());
  assert.equal(shopStopRes.statusCode, 200);
  const shopStopPayload = JSON.parse(String(shopStopRes.body));
  assert.equal(shopStopPayload.ok, true);

  // Driver backend context reflects the saved stop; the bridge applies this to
  // the approved prototype at runtime.
  const driverRes = await request("GET", "/api/employee/context", { cookie: employeeCookie });
  const driverPayload = JSON.parse(String(driverRes.body));
  assert.equal(driverPayload.context.stops.length, 1);
  assert.equal(driverPayload.context.summary.cashReported, 1200);

  // Cashier prototype is served; pending cash exists in the backend for later
  // cashier bridge connection.
  const cashierLogin = await request("POST", "/login", {}, "login=cashier@demo.local&password=demo123");
  const cashierCookie = cookieFromLogin(cashierLogin);
  const cashierRes = await request("GET", "/cashier", { cookie: cashierCookie });
  const cashierBody = String(cashierRes.body);
  assert.ok(cashierBody.includes("Cash Verification"));
  assert.equal(domain.dashboardMetrics(store.load()).cashPending, 120000);

  // Supervisor prototype is served; persisted records hold the stop.
  const supervisorRes = await request("GET", "/supervisor", { cookie: supervisorCookie });
  const supervisorBody = String(supervisorRes.body);
  assert.ok(supervisorBody.includes("Supervisor"));
  assert.equal(store.load().delivery_stops.some((item) => item.retailer_name === "Super Value Mart"), true);

  // Owner metrics reconcile from persisted records.
  const metrics = domain.dashboardMetrics(store.load());
  assert.equal(metrics.cashReported, 120000);
  assert.equal(metrics.deliveryStops, 1);
});

test("supervisor dispatch assignment syncs to employee backend context", async () => {
  store.reset();

  const supervisorLogin = await request("POST", "/login", {}, "login=supervisor@demo.local&password=demo123");
  const supervisorCookie = cookieFromLogin(supervisorLogin);

  const supervisorPage = await request("GET", "/supervisor", { cookie: supervisorCookie });
  const supervisorBody = String(supervisorPage.body);
  assert.ok(supervisorBody.includes("/supervisor-bridge.js"));
  assert.ok(supervisorBody.includes("Supervisor Control Panel"));

  const createRes = await request("POST", "/api/supervisor/dispatch", { cookie: supervisorCookie }, new URLSearchParams({
    route_name: "Secunderabad",
    vehicle_name: "Auto 2 (TS08-002)",
    driver_name: "Ramesh",
    helper_name: "",
    target_amount: "25000",
    notes: "urgent route"
  }).toString());
  assert.equal(createRes.statusCode, 200);
  const createPayload = JSON.parse(String(createRes.body));
  assert.equal(createPayload.ok, true);
  assert.equal(createPayload.result.coverage_name, "Secunderabad");

  const employeeLogin = await request("POST", "/login", {}, "login=employee@demo.local&password=demo123");
  const employeeCookie = cookieFromLogin(employeeLogin);
  const employeeContext = await request("GET", "/api/employee/context", { cookie: employeeCookie });
  const employeePayload = JSON.parse(String(employeeContext.body));
  assert.equal(employeePayload.ok, true);
  assert.equal(employeePayload.context.assignment.coverage, "Secunderabad");
  assert.equal(employeePayload.context.assignment.vehicle, "Auto 2");

  const employeePage = await request("GET", "/employee", { cookie: employeeCookie });
  const employeeBody = String(employeePage.body);
  assert.ok(employeeBody.includes("/employee-bridge.js"));
  assert.ok(employeeBody.includes("lockedShow"));
});

test("login page is real auth entry point with owner bootstrap form", async () => {
  store.reset();

  const loginPage = await request("GET", "/login");
  const loginBody = String(loginPage.body);
  assert.ok(loginBody.includes("Distributor Control"));
  assert.ok(loginBody.includes("Create Owner Account"));
  assert.ok(loginBody.includes('action="/owner/register"'));
  assert.ok(loginBody.includes('name="distributor_name"'));
  assert.ok(!loginBody.includes("/login-bridge.js"));
  assert.ok(!loginBody.includes('href="/employee">Driver</a>'));
  assert.ok(!loginBody.includes("demo123"));

  const bridge = await request("GET", "/login-bridge.js");
  const bridgeBody = String(bridge.body);
  assert.ok(bridgeBody.includes('driver: "/employee"'));
  assert.ok(bridgeBody.includes('salesperson: "/employee"'));
  assert.ok(bridgeBody.includes('"tab-dashboard": "/dashboard"'));
  assert.ok(bridgeBody.includes(".role-tab"));

  const employeePage = await request("GET", "/employee");
  assert.equal(employeePage.statusCode, 303);
  assert.equal(employeePage.headers.Location, "/login");
  assert.equal(employeePage.headers["Set-Cookie"], undefined);
});

test("owner dashboard can create staff login accounts", async () => {
  store.reset();

  const ownerLogin = await request("POST", "/login", {}, "login=owner@demo.local&password=demo123");
  const ownerCookie = cookieFromLogin(ownerLogin);
  const dashboard = await request("GET", "/dashboard", { cookie: ownerCookie });
  const dashboardBody = String(dashboard.body);
  assert.ok(dashboardBody.includes('id="btn-create-user"'));
  assert.ok(dashboardBody.includes('id="su-login"'));

  const payload = new URLSearchParams({
    name: "New Supervisor",
    login: "new.supervisor@example.com",
    password: "strongpass123",
    role: "supervisor",
    employee_id: "emp_0002"
  }).toString();
  const createRes = await request("POST", "/api/owner/setup/users", { cookie: ownerCookie }, payload);
  assert.equal(createRes.statusCode, 200);
  const createPayload = JSON.parse(String(createRes.body));
  assert.equal(createPayload.ok, true);
  assert.equal(createPayload.context.users.some((user) => user.login === "new.supervisor@example.com" && user.role === "supervisor"), true);
});

test("unauthenticated protected routes do not mint privileged sessions", async () => {
  store.reset();

  const dashboard = await request("GET", "/dashboard");
  assert.equal(dashboard.statusCode, 303);
  assert.equal(dashboard.headers.Location, "/login");
  assert.equal(dashboard.headers["Set-Cookie"], undefined);

  const ownerContext = await request("GET", "/api/owner/context");
  assert.equal(ownerContext.statusCode, 401);
  const payload = JSON.parse(String(ownerContext.body));
  assert.equal(payload.ok, false);
});

test("employee sessions cannot read privileged contexts", async () => {
  store.reset();

  const employeeLogin = await request("POST", "/login", {}, "login=employee@demo.local&password=demo123");
  const employeeCookie = cookieFromLogin(employeeLogin);

  for (const path of ["/api/owner/context", "/api/supervisor/context", "/api/cashier/context"]) {
    const res = await request("GET", path, { cookie: employeeCookie });
    assert.equal(res.statusCode, 403);
    const payload = JSON.parse(String(res.body));
    assert.equal(payload.ok, false);
  }
});

test("authenticated mutations without a valid CSRF token are rejected", async () => {
  store.reset();

  const employeeLogin = await request("POST", "/login", {}, "login=employee@demo.local&password=demo123");
  const employeeCookie = cookieFromLogin(employeeLogin);
  const res = await request("POST", "/api/employee/attendance", { cookie: employeeCookie }, "csrf_token=");
  assert.equal(res.statusCode, 403);
  const payload = JSON.parse(String(res.body));
  assert.equal(payload.ok, false);
});

test("reported shop issue renderer treats XSS payload as text", async () => {
  const appJs = await request("GET", "/ui-prototype/app.js");
  const body = String(appJs.body);
  assert.ok(body.includes("shop.textContent=pr.shop"));
  assert.ok(body.includes("document.createTextNode"));
  assert.ok(!body.includes('<strong>${pr.shop}</strong>: ${pr.type}'));
});

test("protected prototype routes require real sessions and enforce roles", async () => {
  store.reset();

  const ownerPage = await request("GET", "/dashboard");
  assert.equal(ownerPage.statusCode, 303);
  assert.equal(ownerPage.headers.Location, "/login");
  assert.equal(ownerPage.headers["Set-Cookie"], undefined);

  const ownerLogin = await request("POST", "/login", {}, "login=owner@demo.local&password=demo123");
  const ownerCookie = cookieFromLogin(ownerLogin);
  const employeePage = await request("GET", "/employee", { cookie: ownerCookie });
  assert.equal(employeePage.statusCode, 403);

  const employeeLogin = await request("POST", "/login", {}, "login=employee@demo.local&password=demo123");
  const employeeCookie = cookieFromLogin(employeeLogin);
  const employeeContext = await request("GET", "/api/employee/context", { cookie: employeeCookie });
  assert.equal(employeeContext.statusCode, 200);
  const employeePayload = JSON.parse(employeeContext.body);
  assert.equal(employeePayload.ok, true);
  assert.equal(employeePayload.context.user.role, "employee");

  const cashierPage = await request("GET", "/cashier", { cookie: employeeCookie });
  assert.equal(cashierPage.statusCode, 403);
});

test("custom user login and session preservation", async () => {
  store.reset();
  const data = store.load();
  const { owner } = users(data);

  const customEmployee = domain.createEmployee(data, owner, {
    name: "Sanjay Driver",
    phone: "9999999999",
    role_type: "driver"
  });
  const customUser = domain.createUser(data, owner, {
    name: "Sanjay Driver",
    login: "sanjay@demo.local",
    password: "custompassword",
    role: "employee",
    employee_id: customEmployee.id
  });
  store.save(data);

  const loginRes = await request("POST", "/login", {}, "login=sanjay@demo.local&password=custompassword");
  assert.equal(loginRes.statusCode, 303);
  assert.ok(loginRes.headers.Location.includes("/employee"));
  const customCookie = cookieFromLogin(loginRes);
  assert.ok(customCookie);

  const pageRes = await request("GET", "/employee", { cookie: customCookie });
  assert.equal(pageRes.statusCode, 200);

  const contextRes = await request("GET", "/api/employee/context", { cookie: customCookie });
  assert.equal(contextRes.statusCode, 200);
  const payload = JSON.parse(String(contextRes.body));
  assert.equal(payload.ok, true);
  assert.equal(payload.context.user.name, "Sanjay Driver");
});

test("isolated concurrent session cookies and role integrations", async () => {
  store.reset();

  // 1. Concurrent isolated logins
  const driverLogin = await request("POST", "/login", {}, "login=employee@demo.local&password=demo123");
  const cashierLogin = await request("POST", "/login", {}, "login=cashier@demo.local&password=demo123");
  const supervisorLogin = await request("POST", "/login", {}, "login=supervisor@demo.local&password=demo123");
  const ownerLogin = await request("POST", "/login", {}, "login=owner@demo.local&password=demo123");

  const driverCookie = cookieFromLogin(driverLogin);
  const cashierCookie = cookieFromLogin(cashierLogin);
  const supervisorCookie = cookieFromLogin(supervisorLogin);
  const ownerCookie = cookieFromLogin(ownerLogin);

  assert.ok(driverCookie.includes("sid="));
  assert.ok(driverCookie.includes("csrf_token="));
  assert.ok(!driverCookie.includes("sid_driver="));
  assert.ok(!cashierCookie.includes("sid_cashier="));
  assert.ok(!supervisorCookie.includes("sid_supervisor="));
  assert.ok(!ownerCookie.includes("sid_owner="));

  // 2. Owner setup creation APIs
  const newEmpRes = await request("POST", "/api/owner/setup/employees", { cookie: ownerCookie }, "name=Test+Driver&phone=8888888888&role=driver");
  assert.equal(newEmpRes.statusCode, 200);
  const newEmpPayload = JSON.parse(String(newEmpRes.body));
  assert.equal(newEmpPayload.ok, true);

  const newRouteRes = await request("POST", "/api/owner/setup/routes", { cookie: ownerCookie }, "name=Dilshuknagar&area=South");
  assert.equal(newRouteRes.statusCode, 200);

  const newVehicleRes = await request("POST", "/api/owner/setup/vehicles", { cookie: ownerCookie }, "name=Tata+Ace&reg=TS09XX1234&type=mini-truck");
  assert.equal(newVehicleRes.statusCode, 200);

  const newProductRes = await request("POST", "/api/owner/setup/products", { cookie: ownerCookie }, "name=Cadbury+Silk&unit=box&price=150");
  assert.equal(newProductRes.statusCode, 200);

  // 3. Supervisor dispatch assignment
  const dispatchRes = await request("POST", "/api/supervisor/dispatch", { cookie: supervisorCookie }, 
    "route_name=Dilshuknagar&vehicle_name=Tata+Ace&driver_name=Test+Driver&helper_name=&target_amount=5000&notes=Morning+run"
  );
  assert.equal(dispatchRes.statusCode, 200);
  const dispatchPayload = JSON.parse(String(dispatchRes.body));
  assert.equal(dispatchPayload.ok, true);

  const assignmentId = dispatchPayload.result.id;

  // Let's create custom driver session for the Test Driver employee
  const data = store.load();
  const testDriverEmp = data.employees.find(e => e.name === "Test Driver");
  const testDriverUser = domain.createUser(data, data.users.find(u => u.role === "owner"), {
    name: "Test Driver",
    login: "testdriver@demo.local",
    password: "password123",
    role: "employee",
    employee_id: testDriverEmp.id
  });
  store.save(data);

  const testDriverLogin = await request("POST", "/login", {}, "login=testdriver@demo.local&password=password123");
  const testDriverCookie = cookieFromLogin(testDriverLogin);

  // Mark driver attendance
  await request("POST", "/api/employee/attendance", { cookie: testDriverCookie });

  // Loading confirm start
  await request("POST", "/api/employee/load-confirm-start", { cookie: testDriverCookie }, 
    `items=${encodeURIComponent(JSON.stringify([{ name: "Cadbury Silk", quantity: 10 }]))}`
  );

  // Driver shop stop with cash collection
  await request("POST", "/api/employee/shop-stop", { cookie: testDriverCookie },
    `shop_name=Lucky+Store&status=delivered&payment_method=cash&collection_amount=1500&delivered_items=${encodeURIComponent(JSON.stringify([{ name: "Cadbury Silk", quantity: 10 }]))}`
  );

  // Driver hand over cash
  const handoverRes = await request("POST", "/api/employee/handover", { cookie: testDriverCookie }, "reported_amount=1500");
  assert.equal(handoverRes.statusCode, 200);
  const handoverPayload = JSON.parse(String(handoverRes.body));
  const handoverId = handoverPayload.result.id;

  // 4. Cashier verification API
  const cashierVerifyRes = await request("POST", "/api/cashier/verify", { cookie: cashierCookie }, `handover_id=${handoverId}&received_amount=1500`);
  assert.equal(cashierVerifyRes.statusCode, 200);
  const cashierPayload = JSON.parse(String(cashierVerifyRes.body));
  assert.equal(cashierPayload.ok, true);
  assert.equal(cashierPayload.result.status, "verified_matched");

  // 5. Supervisor close route
  const closeRes = await request("POST", "/api/supervisor/close", { cookie: supervisorCookie }, `assignment_id=${assignmentId}&close_type=clean&notes=all+good`);
  assert.equal(closeRes.statusCode, 200);
  const closePayload = JSON.parse(String(closeRes.body));
  assert.equal(closePayload.ok, true);
  assert.equal(closePayload.context.closed.find(c => c.id === assignmentId).st, "clean");
});
