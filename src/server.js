const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const store = require("./store");
const domain = require("./domain");

const PORT = Number(process.env.PORT || 3000);
const PROTOTYPE_DIR = path.join(__dirname, "..", "..", "test ui ux", "ux");
const IS_PRODUCTION = process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
const DEMO_MODE = process.env.DEMO_MODE === "true" && !IS_PRODUCTION;
const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || "";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const SUPABASE_AUTH_ENABLED = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const sessions = new Map();

if (process.env.DEMO_MODE === "true" && IS_PRODUCTION) {
  throw new Error("DEMO_MODE=true is not allowed in production or Vercel deployments.");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function parseCookies(header = "") {
  return Object.fromEntries(
    header.split(";").filter(Boolean).map((part) => {
      const [key, ...rest] = part.trim().split("=");
      return [key, decodeURIComponent(rest.join("="))];
    })
  );
}

function cookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, "HttpOnly", "Path=/", "SameSite=Lax"];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (options.secure || IS_PRODUCTION) parts.push("Secure");
  return parts.join("; ");
}

function clearCookie(name) {
  return cookie(name, "", { maxAge: 0 });
}

function csrfMeta(token = "") {
  return token ? `<meta name="csrf-token" content="${escapeHtml(token)}">` : "";
}

function withCsrf(html, token = "") {
  if (!token) return html;
  const field = `<input type="hidden" name="csrf_token" value="${escapeHtml(token)}">`;
  return html
    .replace("</head>", `  ${csrfMeta(token)}\n  </head>`)
    .replace(/(<form\b[^>]*method="post"[^>]*>)/gi, `$1${field}`);
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...headers });
  res.end(body);
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function sendAsset(res, contentType, filePath, headers = {}) {
  const body = fs.readFileSync(filePath);
  res.writeHead(200, { "Content-Type": contentType, ...headers });
  res.end(body);
}

function redirect(res, location, headers = {}) {
  res.writeHead(303, { Location: location, ...headers });
  res.end();
}

function readBody(req) {
  if (req.__body) return Promise.resolve(req.__body);
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      req.__body = Object.fromEntries(new URLSearchParams(body));
      resolve(req.__body);
    });
    req.on("error", reject);
  });
}

async function readApiBody(req) {
  return readBody(req);
}

async function supabaseFetch(pathname, options = {}) {
  const response = await fetch(`${SUPABASE_URL}${pathname}`, {
    ...options,
    headers: {
      apikey: SUPABASE_ANON_KEY,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  if (!response.ok) {
    const message = payload?.msg || payload?.message || payload?.error_description || payload?.error || "Supabase request failed";
    throw new Error(message);
  }
  return payload;
}

async function supabaseAdminFetch(pathname, options = {}) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Supabase service role key is not configured.");
  }
  const response = await fetch(`${SUPABASE_URL}${pathname}`, {
    ...options,
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  if (!response.ok) {
    const message = payload?.msg || payload?.message || payload?.error_description || payload?.error || "Supabase admin request failed";
    throw new Error(message);
  }
  return payload;
}

async function signInWithSupabase(login, password) {
  if (!SUPABASE_AUTH_ENABLED) return null;
  return supabaseFetch("/auth/v1/token?grant_type=password", {
    method: "POST",
    body: JSON.stringify({ email: String(login || "").trim().toLowerCase(), password: String(password || "") })
  });
}

async function signUpOwnerWithSupabase(input) {
  if (!SUPABASE_AUTH_ENABLED) throw new Error("Supabase Auth is not configured.");
  return supabaseFetch("/auth/v1/signup", {
    method: "POST",
    body: JSON.stringify({
      email: String(input.email || "").trim().toLowerCase(),
      password: String(input.password || ""),
      data: {
        owner_name: String(input.owner_name || "").trim(),
        distributor_name: String(input.distributor_name || "").trim(),
        phone: String(input.phone || "").trim()
      }
    })
  });
}

function normalizeEmail(value, field = "Email") {
  const email = String(value || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`${field} is required.`);
  return email;
}

function validatePassword(value) {
  const password = String(value || "");
  if (password.length < 8) throw new Error("Password must be at least 8 characters.");
  return password;
}

function mapEmployeeRoleToUserRole(role) {
  if (role === "driver" || role === "salesperson" || role === "warehouse") return "employee";
  if (["owner", "supervisor", "cashier", "employee"].includes(role)) return role;
  return "employee";
}

function systemOwnerActor(data) {
  return data.users.find((user) => user.role === "owner") || { id: "system", role: "owner" };
}

async function createOwnerAccountWithAdmin(data, input = {}) {
  if (!SUPABASE_AUTH_ENABLED) throw new Error("Supabase Auth is not configured.");
  if (!SUPABASE_SERVICE_ROLE_KEY) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required to create production owner accounts.");
  const email = normalizeEmail(input.email || input.login, "Owner email");
  const password = validatePassword(input.password);
  const distributorName = String(input.distributor_name || "").trim();
  const ownerName = String(input.owner_name || input.name || email).trim();
  const phone = String(input.phone || "").trim();
  if (!distributorName) throw new Error("Distributor name is required.");

  const authUser = await supabaseAdminFetch("/auth/v1/admin/users", {
    method: "POST",
    body: JSON.stringify({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        owner_name: ownerName,
        distributor_name: distributorName,
        phone
      },
      app_metadata: {
        initial_role: "owner"
      }
    })
  });
  const authUserId = authUser?.id || authUser?.user?.id;
  if (!authUserId) throw new Error("Supabase did not return a created user id.");

  const orgRows = await supabaseAdminFetch("/rest/v1/organizations?select=id", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ name: distributorName, created_by: authUserId })
  });
  const organizationId = orgRows?.[0]?.id;
  if (!organizationId) throw new Error("Could not create organization.");

  const employeeRows = await supabaseAdminFetch("/rest/v1/employees?select=id", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      organization_id: organizationId,
      name: ownerName,
      phone: phone || null,
      role_type: "owner",
      status: "active"
    })
  });
  const employeeId = employeeRows?.[0]?.id;
  if (!employeeId) throw new Error("Could not create owner employee.");

  await supabaseAdminFetch("/rest/v1/organization_members", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      organization_id: organizationId,
      user_id: authUserId,
      role: "owner",
      employee_id: employeeId,
      active: true
    })
  });

  data.organization_profile = data.organization_profile || {};
  data.organization_profile.distributor_name = distributorName;
  data.organization_profile.updated_at = new Date().toISOString();
  if (!data.users.some((user) => String(user.login || "").toLowerCase() === email)) {
    const actor = systemOwnerActor(data);
    const localEmployee = domain.createEmployee(data, actor, {
      name: ownerName,
      phone,
      role_type: "owner"
    });
    domain.createUser(data, actor, {
      name: ownerName,
      login: email,
      password,
      role: "owner",
      employee_id: localEmployee.id
    });
  }

  return signInWithSupabase(email, password);
}

async function bootstrapOwnerAccount(accessToken, input = {}) {
  if (!SUPABASE_AUTH_ENABLED || !accessToken) throw new Error("Supabase Auth session is required.");
  const existingSession = await getSupabaseSession(accessToken);
  if (existingSession?.membership) return existingSession.membership;

  const authUser = existingSession?.authUser || await supabaseFetch("/auth/v1/user", {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  const metadata = authUser?.user_metadata || {};
  const distributorName = String(input.distributor_name || metadata.distributor_name || "").trim();
  const ownerName = String(input.owner_name || metadata.owner_name || authUser?.email || "Owner").trim();
  const phone = String(input.phone || metadata.phone || "").trim();
  if (!distributorName) throw new Error("Distributor name is required.");

  const orgRows = await supabaseFetch("/rest/v1/organizations?select=id", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, Prefer: "return=representation" },
    body: JSON.stringify({
      name: distributorName,
      created_by: authUser.id
    })
  });
  const organizationId = orgRows?.[0]?.id;
  if (!organizationId) throw new Error("Could not create organization.");

  const employeeRows = await supabaseFetch("/rest/v1/employees?select=id", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, Prefer: "return=representation" },
    body: JSON.stringify({
      organization_id: organizationId,
      name: ownerName,
      phone: phone || null,
      role_type: "owner",
      status: "active"
    })
  });
  const employeeId = employeeRows?.[0]?.id;
  if (!employeeId) throw new Error("Could not create owner employee.");

  const memberRows = await supabaseFetch("/rest/v1/organization_members?select=id,organization_id,user_id,role,employee_id,active", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, Prefer: "return=representation" },
    body: JSON.stringify({
      organization_id: organizationId,
      user_id: authUser.id,
      role: "owner",
      employee_id: employeeId,
      active: true
    })
  });
  return memberRows?.[0] || null;
}

async function getSupabaseSession(accessToken) {
  if (!SUPABASE_AUTH_ENABLED || !accessToken) return null;
  const authUser = await supabaseFetch("/auth/v1/user", {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  const rows = await supabaseFetch(`/rest/v1/organization_members?select=id,organization_id,user_id,role,employee_id,active&user_id=eq.${encodeURIComponent(authUser.id)}&active=is.true&limit=1`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  const membership = Array.isArray(rows) ? rows[0] : null;
  return { authUser, membership };
}

function normalizeLabel(value) {
  return String(value || "").trim().toLowerCase();
}

function localEmployeeForAuthUser(data, authUser, role) {
  const metadata = authUser?.user_metadata || {};
  const names = [
    metadata.full_name,
    metadata.owner_name,
    authUser?.email ? String(authUser.email).split("@")[0] : ""
  ].map(normalizeLabel).filter(Boolean);
  if (names.length === 0) return null;
  const candidates = data.employees.filter((employee) => {
    if (role !== "employee") return employee.role_type === role;
    return ["driver", "salesperson", "warehouse", "employee"].includes(employee.role_type);
  });
  return candidates.find((employee) => {
    const employeeName = normalizeLabel(employee.name);
    return names.some((name) => employeeName === name || employeeName.startsWith(`${name} `) || name.startsWith(`${employeeName} `));
  }) || null;
}

async function ensureOwnerBootstrapFromSession(accessToken) {
  const session = await getSupabaseSession(accessToken);
  if (session?.membership) return session;
  const metadata = session?.authUser?.user_metadata || {};
  if (!String(metadata.distributor_name || "").trim()) {
    throw new Error("This account is not linked to a distributor workspace. Ask the owner to create your user account.");
  }
  await bootstrapOwnerAccount(accessToken, metadata);
  return getSupabaseSession(accessToken);
}

function localSessionUser(req, data) {
  if (!DEMO_MODE) return null;
  const cookies = parseCookies(req.headers.cookie || "");
  const sid = cookies.sid;
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  const userId = typeof session === "string" ? session : session.userId;
  const user = data.users.find((candidate) => candidate.id === userId && candidate.active) || null;
  if (!user) return null;
  req.auth = {
    mode: "demo",
    csrfToken: typeof session === "string" ? cookies.csrf_token : session.csrfToken,
    user
  };
  return user;
}

async function getCurrentUser(req, data) {
  if (req.auth?.user) return req.auth.user;
  const localUser = localSessionUser(req, data);
  if (localUser) return localUser;

  const cookies = parseCookies(req.headers.cookie || "");
  const accessToken = cookies.sb_access_token;
  if (!SUPABASE_AUTH_ENABLED || !accessToken) return null;
  try {
    const session = await getSupabaseSession(accessToken);
    if (!session?.membership) return null;
    const { authUser, membership } = session;
    const localUser = data.users.find((item) => String(item.login || "").toLowerCase() === String(authUser.email || "").toLowerCase());
    let employeeId = localUser?.employee_id || membership.employee_id || null;
    let employee = employeeId ? data.employees.find((item) => item.id === employeeId) : null;
    if (!employee) {
      employee = localEmployeeForAuthUser(data, authUser, membership.role);
      employeeId = employee?.id || employeeId;
    }
    const user = {
      id: authUser.id,
      organization_id: membership.organization_id,
      name: employee?.name || localUser?.name || authUser.email || "Authenticated user",
      login: authUser.email || authUser.id,
      role: membership.role,
      employee_id: employeeId,
      active: membership.active !== false,
      created_at: authUser.created_at
    };
    req.auth = { mode: "supabase", csrfToken: cookies.csrf_token, user };
    return user;
  } catch {
    return null;
  }
}

function homeFor(user) {
  if (!user) return "/login";
  if (user.role === "employee") return "/employee";
  if (user.role === "cashier") return "/cashier";
  if (user.role === "supervisor") return "/supervisor";
  return "/dashboard";
}

function statusClass(status) {
  if (["closed_clean", "verified_matched", "approved", "resolved", "cash_verified"].includes(status)) return "good";
  if (["closed_exception", "verified_difference", "rejected", "open"].includes(status)) return "bad";
  return "warn";
}

function badge(status) {
  return `<span class="status ${statusClass(status)}">${escapeHtml(status || "unknown")}</span>`;
}

function money(value) {
  return domain.formatMoney(value || 0);
}

function qty(map) {
  const entries = Object.entries(map || {}).filter(([, amount]) => Math.abs(Number(amount)) > 0.0001);
  if (entries.length === 0) return "0";
  return entries.map(([unit, amount]) => `${amount} ${unit}`).join(", ");
}

function option(value, label, selected) {
  return `<option value="${escapeHtml(value)}" ${selected === value ? "selected" : ""}>${escapeHtml(label)}</option>`;
}

function employeeName(data, id) {
  return data.employees.find((item) => item.id === id)?.name || "-";
}

function routeName(data, id) {
  return data.routes.find((item) => item.id === id)?.name || "-";
}

function vehicleName(data, id) {
  return data.vehicles.find((item) => item.id === id)?.name || "-";
}

function flash(url) {
  const message = url.searchParams.get("m");
  const error = url.searchParams.get("e");
  if (error) return `<div class="toast error-toast toast-enter">${escapeHtml(error)}</div>`;
  if (message) return `<div class="toast success-toast toast-enter">${escapeHtml(message)}</div>`;
  return "";
}

function nav(user, active) {
  const links = [];
  if (["owner", "supervisor"].includes(user.role)) links.push(["/dashboard", "Today"]);
  if (user.role === "owner") links.push(["/setup", "Business Setup"]);
  if (["owner", "supervisor"].includes(user.role)) links.push(["/assignments", "Assignments"]);
  if (user.role === "employee") links.push(["/employee", "Employee Home"]);
  if (["cashier", "owner", "supervisor"].includes(user.role)) links.push(["/cashier", "Cashier"]);
  if (["owner", "supervisor"].includes(user.role)) links.push(["/supervisor", "Supervisor"]);
  return `
    <div class="nav">
      ${links.map(([href, label]) => `<a class="${active === href ? "active" : ""}" href="${href}">${label}</a>`).join("")}
      <form class="inline-form" method="post" action="/logout"><button type="submit">Logout</button></form>
    </div>
  `;
}

function layout(user, active, title, body, url) {
  return `<!doctype html>
  <html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)} | Distributor Control V1</title>
    <link rel="stylesheet" href="/styles.css">
    <script defer src="/_vercel/speed-insights/script.js"></script>
  </head>
  <body>
    <main class="shell">
      <header class="topbar">
        <div class="brand">
          <strong>Distributor Control V1</strong>
          <span>${escapeHtml(user.name)} · ${escapeHtml(user.role)} · Daily operations truth layer</span>
        </div>
        ${nav(user, active)}
      </header>
      ${flash(url)}
      ${body}
    </main>
  </body>
  </html>`;
}

function loginPage(url) {
  return `<!doctype html>
  <html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Login | Distributor Control V1</title>
    <link rel="stylesheet" href="/styles.css">
    <script defer src="/_vercel/speed-insights/script.js"></script>
  </head>
  <body>
    <main class="hero">
      <section class="login">
        ${flash(url)}
        <div class="card">
          <h1>Distributor Control</h1>
          <p class="muted">Sign in with the account created by the owner for your role.</p>
          <form method="post" action="/login">
            <label>Email <input name="login" type="email" autocomplete="username" required></label>
            <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
            <button type="submit">Sign in</button>
          </form>
        </div>
        <div class="card">
          <h2>Create Owner Account</h2>
          <p class="muted">Use this once to create the distributor workspace and first owner login.</p>
          <form method="post" action="/owner/register">
            <label>Distributor Name <input name="distributor_name" autocomplete="organization" required></label>
            <label>Owner Name <input name="owner_name" autocomplete="name" required></label>
            <label>Owner Email <input name="email" type="email" autocomplete="username" required></label>
            <label>Phone Optional <input name="phone" autocomplete="tel"></label>
            <label>Password <input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
            <button type="submit">Create owner account</button>
          </form>
          ${DEMO_MODE ? `<p class="small muted">Local demo login remains available only while DEMO_MODE=true.</p>` : ""}
        </div>
      </section>
    </main>
  </body>
  </html>`;
}

function prototypePage(defaultRole = "", bridge = "", csrfToken = "") {
  const html = fs.readFileSync(path.join(PROTOTYPE_DIR, "index.html"), "utf8")
    .replace('href="styles.css"', 'href="/ui-prototype/styles.css"')
    .replace('src="app.js"', `src="/ui-prototype/app.js"${bridge ? `></script><script src="${bridge}"` : ""}`)
    .replace("</body>", defaultRole ? `
      <script>
        (function () {
          let initialLoad = true;
          const roleRoutes = {
            driver: "/employee",
            salesperson: "/employee",
            cashier: "/cashier",
            supervisor: "/supervisor",
            owner: "/dashboard",
            login: "/login"
          };
          const allowed = ${JSON.stringify(defaultRole)};
          const originalShow = window.show;
          if (typeof originalShow === "function") {
            window.show = function lockedShow(name) {
              if (name === "login" && location.pathname !== "/login") {
                if (initialLoad) return;
                location.href = "/login";
                return;
              }
              if (allowed && name !== allowed && !(allowed === "driver" && name === "salesperson")) {
                const target = roleRoutes[name];
                if (target && target !== location.pathname) {
                  location.href = target;
                  return;
                }
              }
              return originalShow.apply(this, arguments);
            };
          }
          document.addEventListener("DOMContentLoaded", () => {
            if (typeof show === "function") show(${JSON.stringify(defaultRole)});
            setTimeout(() => { initialLoad = false; }, 100);
          });
        })();
      </script>
    </body>` : "</body>");
  return withCsrf(html, csrfToken);
}

function canAccessRole(user, expectedRole) {
  if (!expectedRole) return true;
  if (expectedRole === "driver") return user.role === "employee";
  if (expectedRole === "supervisor") return ["owner", "supervisor"].includes(user.role);
  if (expectedRole === "cashier") return ["owner", "supervisor", "cashier"].includes(user.role);
  if (expectedRole === "owner") return user.role === "owner";
  return user.role === expectedRole;
}

function csrfTokenFor(req) {
  return req.auth?.csrfToken || "";
}

function appOrigin(req) {
  const protocol = req.headers["x-forwarded-proto"] || (req.socket && req.socket.encrypted ? "https" : "http");
  return (process.env.APP_ORIGIN || process.env.NEXT_PUBLIC_APP_URL || `${protocol}://${req.headers.host}`).replace(/\/+$/, "");
}

function sameOrigin(value, expected) {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.origin === expected;
  } catch {
    return false;
  }
}

async function validateCsrf(req, res, url) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return true;
  if (url.pathname === "/login") return true;

  const fetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (fetchSite === "cross-site") {
    sendJson(res, 403, { ok: false, error: "Cross-site mutation blocked." });
    return false;
  }

  const expectedOrigin = appOrigin(req);
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (!sameOrigin(origin, expectedOrigin) && !sameOrigin(referer, expectedOrigin)) {
    sendJson(res, 403, { ok: false, error: "Invalid request origin." });
    return false;
  }

  const body = await readBody(req);
  const submitted = req.headers["x-csrf-token"] || body.csrf_token;
  if (!csrfTokenFor(req) || submitted !== csrfTokenFor(req)) {
    sendJson(res, 403, { ok: false, error: "Invalid CSRF token." });
    return false;
  }
  return true;
}

function validatePublicMutationOrigin(req, res) {
  const fetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (fetchSite === "cross-site") {
    sendJson(res, 403, { ok: false, error: "Cross-site mutation blocked." });
    return false;
  }
  const expectedOrigin = appOrigin(req);
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (!sameOrigin(origin, expectedOrigin) && !sameOrigin(referer, expectedOrigin)) {
    sendJson(res, 403, { ok: false, error: "Invalid request origin." });
    return false;
  }
  return true;
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ""));
}

async function createSupabaseEntity(endpoint, payload, actorAccessToken = "") {
  if (!SUPABASE_AUTH_ENABLED) throw new Error("Supabase is not configured.");
  const memberFetch = SUPABASE_SERVICE_ROLE_KEY ? supabaseAdminFetch : supabaseFetch;
  const headers = { Prefer: "return=representation" };
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    if (!actorAccessToken) throw new Error("Session access token is required for Supabase operations.");
    headers.Authorization = `Bearer ${actorAccessToken}`;
  }
  const result = await memberFetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });
  return Array.isArray(result) ? result[0] : result;
}

async function createSupabaseStaffAccount(data, actor, input, ownerAccessToken = "") {
  domain.assertRole(actor, ["owner"]);
  const email = normalizeEmail(input.login, "A valid email login");
  const password = validatePassword(input.password);
  const role = mapEmployeeRoleToUserRole(input.role || input.role_type);
  if (data.users.some((user) => String(user.login || "").toLowerCase() === email)) {
    throw new Error("Login already exists.");
  }

  const memberFetch = SUPABASE_SERVICE_ROLE_KEY ? supabaseAdminFetch : supabaseFetch;
  if (input.employee_id) {
    if (!isUuid(input.employee_id)) {
      throw new Error("Invalid employee selection. Please select an employee created in Supabase (not a mock demo employee).");
    }
    const empData = await memberFetch(`/rest/v1/employees?id=eq.${input.employee_id}&organization_id=eq.${actor.organization_id}&select=id`, {
      headers: SUPABASE_SERVICE_ROLE_KEY ? {} : { Authorization: `Bearer ${ownerAccessToken}` }
    });
    if (!empData || empData.length === 0) {
      throw new Error("The selected employee does not exist in your organization.");
    }
  }

  let authUserId = "";
  if (SUPABASE_SERVICE_ROLE_KEY) {
    const authUser = await supabaseAdminFetch("/auth/v1/admin/users", {
      method: "POST",
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        user_metadata: {
          full_name: String(input.name || email).trim(),
          role
        }
      })
    });
    authUserId = authUser?.id || authUser?.user?.id;
  } else {
    if (!ownerAccessToken) throw new Error("Owner session is required to create production user accounts.");
    const authUser = await supabaseFetch("/auth/v1/signup", {
      method: "POST",
      body: JSON.stringify({
        email,
        password,
        data: {
          full_name: String(input.name || email).trim(),
          role
        }
      })
    });
    authUserId = authUser?.id || authUser?.user?.id;
  }
  if (!authUserId) throw new Error("Supabase did not return a created user id.");

  await memberFetch("/rest/v1/organization_members", {
    method: "POST",
    headers: {
      Prefer: "return=minimal",
      ...(SUPABASE_SERVICE_ROLE_KEY ? {} : { Authorization: `Bearer ${ownerAccessToken}` })
    },
    body: JSON.stringify({
      organization_id: actor.organization_id,
      user_id: authUserId,
      role,
      employee_id: input.employee_id || null,
      active: true
    })
  });

  return domain.createUser(data, actor, {
    name: input.name,
    login: email,
    password,
    role,
    employee_id: input.employee_id
  });
}

function parseJsonField(value, fallback) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function loadedItemsForAssignment(data, assignmentId) {
  return (data.stock_movements || [])
    .filter((item) => item.assignment_id === assignmentId && item.movement_type === "loaded_to_dispatch")
    .map((item) => ({
      id: item.product_id || item.id,
      product_id: item.product_id || "",
      name: item.product_description,
      qty: item.quantity,
      unit: item.unit
    }));
}

function employeeApiContext(data, user) {
  domain.assertRole(user, ["employee"]);
  const assignment = domain.assignmentForUserToday(data, user);
  if (!assignment) {
    return {
      user: { id: user.id, name: user.name, role: user.role },
      assignment: null,
      summary: null,
      attendance: null,
      session: null,
      handover: null,
      loadedItems: [],
      stops: [],
      collections: [],
      returns: [],
      expenses: [],
      problems: []
    };
  }
  const summary = domain.assignmentSummary(data, assignment.id);
  const session = routeSessionForAssignment(data, assignment.id);
  const handover = latestHandoverForAssignment(data, assignment.id);
  const employeeObj = data.employees.find((e) => e.id === user.employee_id);
  const roleType = employeeObj ? employeeObj.role_type : "driver";
  return {
    user: { id: user.id, name: user.name, role: user.role, employee_id: user.employee_id, role_type: roleType },
    assignment: {
      id: assignment.id,
      date: assignment.date,
      status: assignment.status,
      route: routeName(data, assignment.route_id),
      coverage: assignment.coverage_name || routeName(data, assignment.route_id),
      vehicle: vehicleName(data, assignment.vehicle_id),
      helper: assignment.helper_employee_id ? employeeName(data, assignment.helper_employee_id) : "None",
      supervisor: employeeName(data, assignment.supervisor_id),
      target: domain.rupees(assignment.collection_target_amount || 0),
      packages_confirmed_at: assignment.packages_confirmed_at
    },
    summary: {
      cashReported: domain.rupees(summary.cashReported),
      upiPending: domain.rupees(summary.upiPending),
      creditRecorded: domain.rupees(summary.creditRecorded),
      expenseSubmitted: domain.rupees(summary.expenseSubmitted),
      cashPending: domain.rupees(summary.cashPending),
      deliveryStops: summary.deliveryStops,
      loaded: summary.stock.loaded,
      delivered: summary.stock.delivered,
      returned: summary.stock.returned,
      difference: summary.stock.difference
    },
    attendance: attendanceForToday(data, user),
    session,
    handover,
    loadedItems: loadedItemsForAssignment(data, assignment.id),
    stops: (data.delivery_stops || []).filter((item) => item.assignment_id === assignment.id),
    collections: (data.collections || []).filter((item) => item.assignment_id === assignment.id),
    returns: (data.returns || []).filter((item) => item.assignment_id === assignment.id),
    expenses: (data.expenses || []).filter((item) => item.assignment_id === assignment.id),
    problems: (data.problems || []).filter((item) => item.assignment_id === assignment.id)
  };
}

function cashierApiContext(data, user) {
  domain.assertRole(user, ["cashier", "owner", "supervisor"]);
  const m = domain.dashboardMetrics(data);
  const pending = data.cash_handovers
    .filter((item) => item.status === "submitted")
    .map((item) => {
      const assignment = domain.byId(data, "daily_assignments", item.assignment_id);
      return {
        id: item.id,
        emp: employeeName(data, item.employee_id),
        route: `${assignment?.coverage_name || routeName(data, assignment?.route_id)} · ${vehicleName(data, assignment?.vehicle_id)}`,
        amt: domain.rupees(item.reported_amount)
      };
    });
  const verified = data.cash_handovers
    .filter((item) => item.status.startsWith("verified"))
    .map((item) => {
      const assignment = domain.byId(data, "daily_assignments", item.assignment_id);
      const expected = domain.expectedCashForAssignment(data, item.assignment_id);
      return {
        id: item.id,
        emp: employeeName(data, item.employee_id),
        route: `${assignment?.coverage_name || routeName(data, assignment?.route_id)} · ${vehicleName(data, assignment?.vehicle_id)}`,
        amt: domain.rupees(expected),
        recv: domain.rupees(item.received_amount),
        ok: item.status === "verified_matched",
        diff: domain.rupees(item.difference_amount),
        note: item.notes
      };
    });
  const dispatches = data.daily_assignments
    .filter((assignment) => assignment.date === domain.today())
    .map((assignment) => {
      const s = domain.assignmentSummary(data, assignment.id);
      const handover = latestHandoverForAssignment(data, assignment.id);
      return {
        id: assignment.id,
        date: "Today",
        route: assignment.coverage_name || routeName(data, assignment.route_id),
        vehicle: vehicleName(data, assignment.vehicle_id),
        driver: employeeName(data, assignment.assigned_employee_id),
        helper: assignment.helper_employee_id ? employeeName(data, assignment.helper_employee_id) : "None",
        status: assignment.status,
        loaded: qty(s.stock.loaded),
        delivered: qty(s.stock.delivered),
        returned: qty(s.stock.returned),
        diff: qty(s.stock.difference),
        collections: domain.formatMoney(s.collectionsReported),
        cashV: handover ? (handover.status.startsWith("verified") ? domain.formatMoney(handover.received_amount) : "—") : "—",
        upi: domain.formatMoney(s.upiPending),
        problems: s.openProblems
      };
    });
  return {
    user: { id: user.id, name: user.name, role: user.role },
    stats: {
      expected: domain.rupees(m.cashReported),
      verified: domain.rupees(m.cashVerified),
      upi: domain.rupees(m.upiPending)
    },
    pending,
    verified,
    dispatches
  };
}

function supervisorApiContext(data, user) {
  domain.assertRole(user, ["owner", "supervisor"]);
  const dispatches = data.daily_assignments
    .filter((assignment) => assignment.date === domain.today())
    .map((assignment) => {
      const s = domain.assignmentSummary(data, assignment.id);
      const handover = latestHandoverForAssignment(data, assignment.id);
      return {
        id: assignment.id,
        date: "Today",
        route: assignment.coverage_name || routeName(data, assignment.route_id),
        vehicle: vehicleName(data, assignment.vehicle_id),
        driver: employeeName(data, assignment.assigned_employee_id),
        helper: assignment.helper_employee_id ? employeeName(data, assignment.helper_employee_id) : "None",
        status: assignment.status,
        loaded: qty(s.stock.loaded),
        delivered: qty(s.stock.delivered),
        returned: qty(s.stock.returned),
        diff: qty(s.stock.difference),
        collections: domain.formatMoney(s.collectionsReported),
        cashV: handover ? (handover.status.startsWith("verified") ? domain.formatMoney(handover.received_amount) : "—") : "—",
        upi: domain.formatMoney(s.upiPending),
        problems: s.openProblems
      };
    });

  const blocking = data.exceptions
    .filter((exc) => exc.status === "open")
    .map((exc) => {
      const assignment = domain.byId(data, "daily_assignments", exc.assignment_id);
      return {
        id: exc.id,
        type: exc.exception_type === "cash_difference" ? "Cash Mismatch" : "Stock Difference",
        emp: assignment ? employeeName(data, assignment.assigned_employee_id) : "System",
        route: assignment ? (assignment.coverage_name || routeName(data, assignment.route_id)) : "General",
        amt: domain.rupees(exc.amount),
        detail: exc.description
      };
    });

  const ready = data.daily_assignments
    .filter((assignment) => assignment.status === "ended")
    .map((assignment) => {
      const s = domain.assignmentSummary(data, assignment.id);
      return {
        id: assignment.id,
        emp: employeeName(data, assignment.assigned_employee_id),
        route: assignment.coverage_name || routeName(data, assignment.route_id),
        vehicle: vehicleName(data, assignment.vehicle_id),
        shops: s.deliveryStops,
        cash: domain.rupees(s.cashReported),
        loaded: Object.values(s.stock.loaded).reduce((sum, a) => sum + a, 0),
        delivered: Object.values(s.stock.delivered).reduce((sum, a) => sum + a, 0),
        returned: Object.values(s.stock.returned).reduce((sum, a) => sum + a, 0),
        diff: Object.values(s.stock.difference).reduce((sum, a) => sum + a, 0),
        upi: domain.rupees(s.upiPending)
      };
    });

  const expenses = data.expenses
    .filter((exp) => ["submitted", "needs_review"].includes(exp.status))
    .map((exp) => ({
      id: exp.id,
      emp: employeeName(data, exp.employee_id),
      cat: exp.category,
      amt: domain.rupees(exp.amount),
      status: exp.status
    }));

  const returns = data.returns
    .filter((ret) => ret.status === "reported")
    .map((ret) => ({
      id: ret.id,
      product: ret.product_description,
      qty: ret.quantity,
      unit: ret.unit,
      reason: ret.reason,
      emp: employeeName(data, ret.employee_id),
      shop: ret.retailer_name
    }));

  const problems = data.problems
    .filter((prob) => ["open", "assigned"].includes(prob.status))
    .map((prob) => ({
      id: prob.id,
      shop: prob.retailer_name || "Route Problem",
      type: prob.problem_type,
      desc: prob.description,
      emp: employeeName(data, prob.employee_id)
    }));

  const closed = data.daily_assignments
    .filter((assignment) => assignment.status.startsWith("closed"))
    .map((assignment) => ({
      id: assignment.id,
      emp: employeeName(data, assignment.assigned_employee_id),
      route: assignment.coverage_name || routeName(data, assignment.route_id),
      st: assignment.status === "closed_clean" ? "clean" : assignment.status === "closed_exception" ? "exception" : "pending"
    }));

  return {
    dispatches,
    blocking,
    ready,
    expenses,
    returns,
    problems,
    closed,
    employees: data.employees.filter((e) => e.status === "active"),
    routes: data.routes.filter((r) => r.active),
    vehicles: data.vehicles.filter((v) => v.active),
    products: data.products.filter((p) => p.active !== false)
  };
}

async function hydrateOwnerSetupFromSupabase(data, user, accessToken) {
  if (!SUPABASE_AUTH_ENABLED || !accessToken) return;
  const fetchOpts = SUPABASE_SERVICE_ROLE_KEY ? {} : { Authorization: `Bearer ${accessToken}` };
  const memberFetch = SUPABASE_SERVICE_ROLE_KEY ? supabaseAdminFetch : supabaseFetch;
  
  try {
    const orgId = user.organization_id;
    const [employees, routes, vehicles, products, retailers] = await Promise.all([
      memberFetch(`/rest/v1/employees?organization_id=eq.${orgId}`, { headers: fetchOpts }),
      memberFetch(`/rest/v1/routes?organization_id=eq.${orgId}`, { headers: fetchOpts }),
      memberFetch(`/rest/v1/vehicles?organization_id=eq.${orgId}`, { headers: fetchOpts }),
      memberFetch(`/rest/v1/products?organization_id=eq.${orgId}`, { headers: fetchOpts }),
      memberFetch(`/rest/v1/retailers?organization_id=eq.${orgId}`, { headers: fetchOpts })
    ]);
    
    if (Array.isArray(employees)) data.employees = employees;
    if (Array.isArray(routes)) data.routes = routes;
    if (Array.isArray(vehicles)) data.vehicles = vehicles;
    if (Array.isArray(products)) data.products = products;
    if (Array.isArray(retailers)) data.retailers = retailers;
  } catch (error) {
    console.warn("Hydration from Supabase failed, falling back to local cache:", error.message);
  }
}

async function ownerApiContext(data, user, req) {
  domain.assertRole(user, ["owner"]);
  if (req) {
    const accessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
    await hydrateOwnerSetupFromSupabase(data, user, accessToken);
  }
  const m = domain.dashboardMetrics(data);
  const actions = [];
  
  data.exceptions
    .filter((exc) => exc.status === "open")
    .forEach((exc) => {
      actions.push({
        id: exc.id,
        sev: exc.severity === "high" ? "critical" : "pending",
        txt: `${exc.title}: ${exc.description}`
      });
    });

  data.daily_assignments
    .filter((assignment) => assignment.date <= domain.today() && ["active", "ended", "planned"].includes(assignment.status))
    .forEach((assignment) => {
      actions.push({
        id: assignment.id,
        sev: "pending",
        txt: `Route not closed: ${employeeName(data, assignment.assigned_employee_id)} · ${assignment.coverage_name || routeName(data, assignment.route_id)}`
      });
    });

  const pendingExpenses = data.expenses.filter((item) => ["submitted", "needs_review"].includes(item.status)).length;
  if (pendingExpenses > 0) {
    actions.push({
      sev: "pending",
      txt: `${pendingExpenses} expense(s) pending approval`
    });
  }

  const pendingReturns = data.returns.filter((item) => item.status === "reported").length;
  if (pendingReturns > 0) {
    actions.push({
      sev: "pending",
      txt: `${pendingReturns} return(s) pending classification`
    });
  }

  if (m.upiPending > 0) {
    actions.push({
      sev: "info",
      txt: `UPI ${domain.formatMoney(m.upiPending)} pending bank verification`
    });
  }

  const cashierPending = data.cash_handovers
    .filter((item) => item.status === "submitted")
    .map((item) => {
      const assignment = domain.byId(data, "daily_assignments", item.assignment_id);
      return {
        id: item.id,
        emp: employeeName(data, item.employee_id),
        route: `${assignment?.coverage_name || routeName(data, assignment?.route_id)} · ${vehicleName(data, assignment?.vehicle_id)}`,
        amt: domain.rupees(item.reported_amount)
      };
    });

  const cashierVerified = data.cash_handovers
    .filter((item) => item.status.startsWith("verified"))
    .map((item) => {
      const assignment = domain.byId(data, "daily_assignments", item.assignment_id);
      const expected = domain.expectedCashForAssignment(data, item.assignment_id);
      return {
        id: item.id,
        emp: employeeName(data, item.employee_id),
        route: `${assignment?.coverage_name || routeName(data, assignment?.route_id)} · ${vehicleName(data, assignment?.vehicle_id)}`,
        amt: domain.rupees(expected),
        recv: domain.rupees(item.received_amount),
        ok: item.status === "verified_matched",
        diff: domain.rupees(item.difference_amount),
        note: item.notes
      };
    });

  const dispatches = data.daily_assignments
    .filter((assignment) => assignment.date === domain.today())
    .map((assignment) => {
      const s = domain.assignmentSummary(data, assignment.id);
      const handover = latestHandoverForAssignment(data, assignment.id);
      return {
        id: assignment.id,
        date: "Today",
        route: assignment.coverage_name || routeName(data, assignment.route_id),
        vehicle: vehicleName(data, assignment.vehicle_id),
        driver: employeeName(data, assignment.assigned_employee_id),
        helper: assignment.helper_employee_id ? employeeName(data, assignment.helper_employee_id) : "None",
        status: assignment.status,
        loaded: qty(s.stock.loaded),
        delivered: qty(s.stock.delivered),
        returned: qty(s.stock.returned),
        diff: qty(s.stock.difference),
        collections: domain.formatMoney(s.collectionsReported),
        cashV: handover ? (handover.status.startsWith("verified") ? domain.formatMoney(handover.received_amount) : "—") : "—",
        upi: domain.formatMoney(s.upiPending),
        problems: s.openProblems
      };
    });

  return {
    user: { id: user.id, name: user.name, role: user.role },
    stats: {
      employeesPresent: m.employeesPresent,
      routesActive: m.routesActive,
      cashVerified: domain.rupees(m.cashVerified),
      openExceptions: m.openExceptions,
      stockLoaded: qty(m.stockLoaded),
      stockDifference: qty(m.stockDifference),
      deliveryStops: m.deliveryStops,
      returnsPending: m.pendingReturns
    },
    actions,
    employees: data.employees,
    routes: data.routes,
    vehicles: data.vehicles,
    users: data.users.map((u) => ({ id: u.id, name: u.name, login: u.login, role: u.role, employee: employeeName(data, u.employee_id) })),
    products: data.products,
    retailers: data.retailers || [],
    cashierPending,
    cashierVerified,
    dispatches
  };
}

function currentEmployeeAssignment(data, user) {
  const assignment = domain.assignmentForUserToday(data, user);
  if (!assignment) throw new Error("No dispatch assigned for today.");
  return assignment;
}

async function apiAction(req, res, data, user, fn, contextFn = employeeApiContext, ignoreSaveFailure = false) {
  try {
    const result = await fn();
    try {
      store.save(data);
    } catch (err) {
      if (!ignoreSaveFailure) throw err;
      console.warn("Local cache save failed, ignoring because Supabase write succeeded:", err.message);
    }
    const payload = { ok: true, result };
    if (contextFn) payload.context = await contextFn(data, user, req);
    return sendJson(res, 200, payload);
  } catch (error) {
    return sendJson(res, 400, { ok: false, error: error.message });
  }
}

function recordPrototypeLoadConfirmStart(data, user, body) {
  const assignment = currentEmployeeAssignment(data, user);
  const items = parseJsonField(body.items, []);
  const existingLoaded = loadedItemsForAssignment(data, assignment.id);
  if (existingLoaded.length === 0) {
    for (const item of items) {
      if (Number(item.quantity || 0) <= 0) continue;
      domain.recordDispatchLoading(data, user, {
        assignment_id: assignment.id,
        product_description: item.name,
        quantity: item.quantity,
        unit: item.unit || "case"
      });
    }
  }
  if (!assignment.packages_confirmed_at) domain.confirmPackagesTaken(data, user, assignment.id);
  const active = (data.route_sessions || []).some((session) => session.assignment_id === assignment.id && session.status === "active");
  if (!active && assignment.status === "planned") domain.startRoute(data, user, assignment.id);
  return assignment;
}

function recordPrototypeShopStop(data, user, body) {
  const assignment = currentEmployeeAssignment(data, user);
  const delivered = parseJsonField(body.delivered_items, []);
  const returned = parseJsonField(body.returned_items, []);
  const shopName = String(body.shop_name || "Retailer").trim() || "Retailer";
  const statusMap = { delivered: "delivered", refused: "rejected", closed: "shop_closed" };
  return domain.recordShopStop(data, user, {
    assignment_id: assignment.id,
    retailer_id: body.retailer_id || null,
    retailer_name: shopName,
    delivery_status: statusMap[body.status] || "delivered",
    payment_method: body.payment_method || "cash",
    collection_amount: body.collection_amount,
    delivered_items: delivered,
    returned_items: returned,
    return_reason: body.return_reason || "other",
    problem_type: body.problem_type,
    problem_note: body.problem_note,
    notes: body.notes || ""
  });
}

function compactName(value) {
  return String(value || "")
    .replace(/\([^)]*\)/g, "")
    .trim()
    .toLowerCase();
}

function findEmployeeByDisplayName(data, name) {
  const wanted = compactName(name);
  return data.employees.find((employee) => compactName(employee.name).startsWith(wanted))
    || data.employees.find((employee) => compactName(employee.name).includes(wanted));
}

function findOrCreateRoute(data, user, routeNameValue) {
  const name = String(routeNameValue || "Daily Coverage").trim();
  const existing = data.routes.find((route) => compactName(route.name).includes(compactName(name)) || compactName(name).includes(compactName(route.area)));
  if (existing) return existing;
  if (user.role === "owner") {
    return domain.createRoute(data, user, {
      name: `${name} Route`,
      area: name
    });
  }
  const route = {
    id: `route_proto_${Date.now()}_${data.routes.length + 1}`,
    organization_id: data.organizations?.[0]?.id || "org_demo",
    name: `${name} Route`,
    area: name,
    active: true,
    created_at: new Date().toISOString()
  };
  data.routes.push(route);
  return route;
}

function findOrCreateVehicle(data, user, vehicleDisplay) {
  const display = String(vehicleDisplay || "Auto").trim();
  const name = display.replace(/\([^)]*\)/g, "").trim();
  const registration = (display.match(/\(([^)]*)\)/) || [])[1] || "";
  const existing = data.vehicles.find((vehicle) => compactName(vehicle.name) === compactName(name) || (registration && vehicle.registration_number === registration));
  if (existing) return existing;
  if (user.role === "owner") {
    return domain.createVehicle(data, user, {
      name,
      registration_number: registration,
      vehicle_type: "auto"
    });
  }
  const vehicle = {
    id: `vehicle_proto_${Date.now()}_${data.vehicles.length + 1}`,
    organization_id: data.organizations?.[0]?.id || "org_demo",
    name,
    registration_number: registration,
    vehicle_type: "auto",
    active: true,
    created_at: new Date().toISOString()
  };
  data.vehicles.push(vehicle);
  return vehicle;
}

function createPrototypeDispatch(data, user, body) {
  domain.assertRole(user, ["owner", "supervisor"]);
  const driver = findEmployeeByDisplayName(data, body.driver_name);
  if (!driver) throw new Error(`Driver not found: ${body.driver_name || ""}`);
  const helper = body.helper_name ? findEmployeeByDisplayName(data, body.helper_name) : null;
  const route = findOrCreateRoute(data, user, body.route_name);
  const vehicle = findOrCreateVehicle(data, user, body.vehicle_name);
  return domain.createAssignment(data, user, {
    date: domain.today(),
    route_id: route.id,
    coverage_name: body.route_name,
    coverage_notes: body.notes,
    vehicle_id: vehicle.id,
    assigned_employee_id: driver.id,
    helper_employee_id: helper?.id || "",
    supervisor_id: user.employee_id,
    collection_target_amount: body.target_amount,
    notes: body.notes
  });
}

function metric(label, value, note = "") {
  return `<div class="card quarter metric"><span class="label">${escapeHtml(label)}</span><span class="value">${escapeHtml(value)}</span>${note ? `<span class="muted small">${escapeHtml(note)}</span>` : ""}</div>`;
}

function productOptions(data, selected = "") {
  const products = (data.products || []).filter((product) => product.active !== false);
  return `<option value="">Manual / not listed</option>${products.map((product) => {
    const aliases = product.aliases?.length ? ` (${product.aliases.join(", ")})` : "";
    const price = domain.rupees(product.default_price || 0);
    return `<option value="${escapeHtml(product.id)}" data-unit="${escapeHtml(product.default_unit || "case")}" data-zone="${escapeHtml(product.storage_zone || "")}" data-price="${escapeHtml(price)}" ${selected === product.id ? "selected" : ""}>${escapeHtml(product.name)}${escapeHtml(aliases)} · ${escapeHtml(product.pack_size || product.default_unit || "")} · ${money(product.default_price || 0)}</option>`;
  }).join("")}`;
}

function productSelect(data, required = false) {
  return `<label>Product <select name="product_id" class="product-select" ${required ? "required" : ""}>${productOptions(data)}</select></label>`;
}

function productDefaultsScript() {
  return `<script>
    document.querySelectorAll("form").forEach((form) => {
      const select = form.querySelector(".product-select");
      if (!select) return;
      const applyProductDefaults = () => {
        const selected = select.selectedOptions[0];
        if (!selected || !selected.value) return;
        const unit = form.querySelector('[name="unit"]');
        const zone = form.querySelector('[name="storage_zone"]');
        const value = form.querySelector('[name="value"], [name="delivered_value"]');
        if (unit && selected.dataset.unit) unit.value = selected.dataset.unit;
        if (zone && selected.dataset.zone) zone.value = selected.dataset.zone;
        if (value && selected.dataset.price && !value.value) value.value = selected.dataset.price;
      };
      select.addEventListener("change", applyProductDefaults);
      applyProductDefaults();
    });
  </script>`;
}

function actionItem(label, value, note, tone = "warn") {
  return `<div class="action-item">
    <div>
      <strong>${escapeHtml(label)}</strong>
      <span>${escapeHtml(note)}</span>
    </div>
    <b class="${escapeHtml(tone)}">${escapeHtml(value)}</b>
  </div>`;
}

function dashboardPage(data, user, url) {
  domain.assertRole(user, ["owner", "supervisor"]);
  const m = domain.dashboardMetrics(data);
  const dispatchesNotClosed = m.routesNotClosed;
  const assignmentsToClose = data.daily_assignments.filter((item) => item.date <= domain.today() && !String(item.status).startsWith("closed"));
  const pendingExpenses = (data.expenses || []).filter((item) => ["submitted", "needs_review"].includes(item.status)).length;
  const pendingReturns = (data.returns || []).filter((item) => item.status === "reported").length;
  const body = `
    <section class="page-stack">
      <div class="page-head">
        <div>
          <h1>Today</h1>
          <p class="muted">Daily dispatch, cash, and exception status.</p>
        </div>
        <a class="button primary" href="/assignments">New Dispatch</a>
      </div>

      <div class="summary-row">
        ${metric("Present", `${m.employeesPresent}`, "employees present / late")}
        ${metric("Active dispatches", m.routesActive, `${dispatchesNotClosed} not closed`)}
        ${metric("Verified cash", money(m.cashVerified), "cashier-confirmed")}
        ${metric("Open exceptions", m.openExceptions, `cash mismatch ${money(m.cashMismatchAmount)}`)}
        ${metric("Stock loaded", qty(m.stockLoaded), "loaded into autos")}
        ${metric("Stock difference", qty(m.stockDifference), "loaded - delivered - returned")}
        ${metric("Delivery stops", m.deliveryStops, "shops visited/reported")}
        ${metric("Returns pending", m.pendingReturns, "office verification pending")}
      </div>

      <div class="dashboard-main">
        <div class="card dispatch-panel">
          <div class="panel-head">
            <div>
              <h2>Dispatches To Close</h2>
              <p class="muted small">Focus on routes that still need supervisor attention.</p>
            </div>
            <a href="/supervisor">Open closing desk</a>
          </div>
        <table><thead><tr><th>Coverage</th><th>Vehicle</th><th>Driver</th><th>Status</th><th>Loaded</th><th>Delivered</th><th>Returned</th><th>Difference</th><th>Collections</th><th>Verified Cash</th><th>Pending UPI</th><th>Open Problems</th></tr></thead><tbody>
          ${assignmentsToClose.map((assignment) => {
            const s = domain.assignmentSummary(data, assignment.id);
            return `<tr><td>${escapeHtml(assignment.coverage_name || routeName(data, assignment.route_id))}</td><td>${escapeHtml(vehicleName(data, assignment.vehicle_id))}</td><td>${escapeHtml(employeeName(data, assignment.assigned_employee_id))}</td><td>${badge(assignment.status)}</td><td>${escapeHtml(qty(s.stock.loaded))}</td><td>${escapeHtml(qty(s.stock.delivered))}</td><td>${escapeHtml(qty(s.stock.returned))}</td><td>${escapeHtml(qty(s.stock.difference))}</td><td>${money(s.collectionsReported)}</td><td>${money(s.cashVerified)}</td><td>${money(s.upiPending)}</td><td>${s.openProblems}</td></tr>`;
          }).join("")}
        </tbody></table>
        </div>

        <aside class="card action-panel">
          <h2>Action Required</h2>
          <div class="action-list">
            ${actionItem("Dispatches not closed", m.routesNotClosed, "active or ended dispatches", m.routesNotClosed ? "warn" : "good")}
            ${actionItem("Cash mismatch", money(m.cashMismatchAmount), "difference needs resolution", m.cashMismatchAmount ? "bad" : "good")}
            ${actionItem("Cash pending", money(m.cashPending), "reported cash not verified", m.cashPending ? "warn" : "good")}
            ${actionItem("UPI pending", money(m.upiPending), "manual bank check later", m.upiPending ? "warn" : "good")}
            ${actionItem("Expenses pending", pendingExpenses, "approval or review needed", pendingExpenses ? "warn" : "good")}
            ${actionItem("Open problems", m.openProblems, "field issues still open", m.openProblems ? "bad" : "good")}
            ${actionItem("Returns pending", pendingReturns, "office verification pending", pendingReturns ? "warn" : "good")}
            ${actionItem("Stock difference", qty(m.stockDifference), "loaded - delivered - returned", Object.values(m.stockDifference).some((amount) => amount !== 0) ? "bad" : "good")}
          </div>
        </aside>
      </div>

      <div class="card money-panel">
        <div class="panel-head">
          <div>
            <h2>Money Verification</h2>
            <p class="muted small">Reported, verified, and pending values are kept separate.</p>
          </div>
        </div>
        <div class="money-grid">
          <div><span>Reported collections</span><strong>${money(m.collectionsReported)}</strong></div>
          <div><span>Verified cash</span><strong class="good">${money(m.cashVerified)}</strong></div>
          <div><span>Pending cash</span><strong class="warn">${money(m.cashPending)}</strong></div>
          <div><span>Pending UPI</span><strong class="warn">${money(m.upiPending)}</strong></div>
          <div><span>Pending cheque</span><strong class="warn">${money(m.chequePending)}</strong></div>
        </div>
      </div>

      <div class="card money-panel">
        <div class="panel-head"><div><h2>Stock Movement</h2><p class="muted small">Lightweight dispatch ledger, not full ERP inventory.</p></div></div>
        <div class="money-grid">
          <div><span>Stock inward today</span><strong>${escapeHtml(qty(m.stockInward))}</strong></div>
          <div><span>Loaded to autos</span><strong>${escapeHtml(qty(m.stockLoaded))}</strong></div>
          <div><span>Delivered to shops</span><strong>${escapeHtml(qty(m.stockDelivered))}</strong></div>
          <div><span>Returned from shops</span><strong>${escapeHtml(qty(m.stockReturned))}</strong></div>
          <div><span>Dispatch difference</span><strong class="warn">${escapeHtml(qty(m.stockDifference))}</strong></div>
        </div>
      </div>
    </section>`;
  return layout(user, "/dashboard", "Dashboard", body, url);
}

function setupPage(data, user, url) {
  domain.assertRole(user, ["owner"]);
  const tab = url.searchParams.get("tab") || "profile";
  const profile = data.organization_profile || {};
  
  const tabs = [
    { id: "profile", label: "Context" },
    { id: "products", label: "Products" },
    { id: "employees", label: "Employees" },
    { id: "users", label: "Users" },
    { id: "routes", label: "Routes" },
    { id: "vehicles", label: "Vehicles" },
    { id: "retailers", label: "Retailers" }
  ];

  const tabNav = `<div class="tabs-nav">${tabs.map(t => `<a href="?tab=${t.id}" class="${t.id === tab ? 'active' : ''}">${t.label}</a>`).join("")}</div>`;

  let tabContent = "";

  if (tab === "profile") {
    tabContent = `
      <div class="card half">
        <h2>Company Context</h2>
        <form method="post" action="/setup/profile?tab=profile">
          <label>Distributor Name <input name="distributor_name" value="${escapeHtml(profile.distributor_name || "")}" required></label>
          <label>Business Notes <textarea name="business_notes">${escapeHtml(profile.business_notes || "")}</textarea></label>
          <label>Local Language / Jargon <textarea name="operating_language">${escapeHtml(profile.operating_language || "")}</textarea></label>
          <label>Cash Handover Rule <textarea name="cash_handover_rule">${escapeHtml(profile.cash_handover_rule || "")}</textarea></label>
          <label>UPI Verification Rule <textarea name="upi_verification_rule">${escapeHtml(profile.upi_verification_rule || "")}</textarea></label>
          <button class="button primary">Save company context</button>
        </form>
      </div>`;
  } else if (tab === "products") {
    const products = (data.products || []).map((product) => `<tr><td>${escapeHtml(product.name)}</td><td>${escapeHtml(product.sku_code || "-")}</td><td>${escapeHtml(product.aliases?.join(", ") || "-")}</td><td>${escapeHtml(product.pack_size || "-")}</td><td>${escapeHtml(product.default_unit)}</td><td>${escapeHtml(product.storage_zone)}</td><td>${money(product.default_price)}</td></tr>`).join("");
    tabContent = `
      <div class="card half">
        <h2>Create Product</h2>
        <form method="post" action="/setup/products?tab=products">
          <label>Product Name <input name="name" placeholder="Cadbury Dairy Milk Silk" required></label>
          <label>SKU / Code Optional <input name="sku_code" placeholder="SILK-60"></label>
          <label>Aliases / Local Names <input name="aliases" placeholder="Milk Silk, Silk, MS"></label>
          <label>Pack Size <input name="pack_size" placeholder="24 box / 48 pcs"></label>
          <div class="form-row">
            <label>Default Unit <select name="default_unit">${["case", "box", "packet", "piece"].map((unit) => option(unit, unit)).join("")}</select></label>
            <label>Storage Zone <select name="storage_zone">${["shaded", "AC", "returns/quarantine"].map((zone) => option(zone, zone)).join("")}</select></label>
          </div>
          <label>Default Price / Value <input name="default_price" inputmode="decimal" placeholder="2400"></label>
          <button class="button primary">Create product</button>
        </form>
      </div>
      <div class="card">
        <h2>Product Catalog</h2>
        <table><thead><tr><th>Product</th><th>SKU</th><th>Aliases</th><th>Pack</th><th>Unit</th><th>Zone</th><th>Default Value</th></tr></thead><tbody>${products}</tbody></table>
      </div>`;
  } else if (tab === "employees") {
    const employees = data.employees.map((employee) => `<tr><td>${escapeHtml(employee.name)}</td><td>${escapeHtml(employee.phone)}</td><td>${badge(employee.role_type)}</td><td>${escapeHtml(employee.status)}</td></tr>`).join("");
    tabContent = `
      <div class="card half">
        <h2>Create Employee</h2>
        <form method="post" action="/setup/employees?tab=employees">
          <label>Name <input name="name" required></label>
          <label>Phone <input name="phone"></label>
          <label>Role Type <select name="role_type">${["owner", "supervisor", "cashier", "salesperson", "driver", "warehouse", "admin"].map((r) => option(r, r)).join("")}</select></label>
          <button class="button primary">Create employee</button>
        </form>
      </div>
      <div class="card half">
        <h2>Employees</h2>
        <table><thead><tr><th>Name</th><th>Phone</th><th>Role</th><th>Status</th></tr></thead><tbody>${employees}</tbody></table>
      </div>`;
  } else if (tab === "users") {
    const employeeOptions = data.employees.map((employee) => option(employee.id, `${employee.name} (${employee.role_type})`)).join("");
    const users = data.users.map((appUser) => `<tr><td>${escapeHtml(appUser.name)}</td><td>${escapeHtml(appUser.login)}</td><td>${badge(appUser.role)}</td><td>${escapeHtml(employeeName(data, appUser.employee_id))}</td></tr>`).join("");
    tabContent = `
      <div class="card half">
        <h2>Create User</h2>
        <form method="post" action="/setup/users?tab=users">
          <label>Name <input name="name" required></label>
          <label>Email Login <input name="login" type="email" required></label>
          <label>Password <input name="password" type="password" minlength="8" autocomplete="new-password" ${DEMO_MODE ? 'value="demo123"' : ""} required></label>
          <label>Role <select name="role">${["owner", "supervisor", "cashier", "employee"].map((r) => option(r, r)).join("")}</select></label>
          <label>Linked Employee <select name="employee_id">${employeeOptions}</select></label>
          <button class="button primary">Create user</button>
        </form>
      </div>
      <div class="card half">
        <h2>Users</h2>
        <table><thead><tr><th>Name</th><th>Login</th><th>Role</th><th>Employee</th></tr></thead><tbody>${users}</tbody></table>
      </div>`;
  } else if (tab === "routes") {
    const routes = data.routes.map((route) => `<tr><td>${escapeHtml(route.name)}</td><td>${escapeHtml(route.area)}</td><td>${route.active ? "Active" : "Inactive"}</td></tr>`).join("");
    tabContent = `
      <div class="card half">
        <h2>Create Route</h2>
        <form method="post" action="/setup/routes?tab=routes">
          <label>Name <input name="name" required></label>
          <label>Area <input name="area"></label>
          <button class="button primary">Create route</button>
        </form>
      </div>
      <div class="card half">
        <h2>Routes</h2>
        <table><thead><tr><th>Name</th><th>Area</th><th>Status</th></tr></thead><tbody>${routes}</tbody></table>
      </div>`;
  } else if (tab === "vehicles") {
    const vehicles = data.vehicles.map((vehicle) => `<tr><td>${escapeHtml(vehicle.name)}</td><td>${escapeHtml(vehicle.registration_number)}</td><td>${escapeHtml(vehicle.vehicle_type)}</td></tr>`).join("");
    tabContent = `
      <div class="card half">
        <h2>Create Vehicle</h2>
        <form method="post" action="/setup/vehicles?tab=vehicles">
          <label>Name <input name="name" required></label>
          <label>Registration Number <input name="registration_number"></label>
          <label>Vehicle Type <select name="vehicle_type">${["auto", "van", "truck", "bike"].map((r) => option(r, r)).join("")}</select></label>
          <button class="button primary">Create vehicle</button>
        </form>
      </div>
      <div class="card half">
        <h2>Vehicles</h2>
        <table><thead><tr><th>Name</th><th>Registration</th><th>Type</th></tr></thead><tbody>${vehicles}</tbody></table>
      </div>`;
  } else if (tab === "retailers") {
    const routeOptions = data.routes.filter((route) => route.active !== false).map((route) => option(route.id, route.name)).join("");
    const retailers = (data.retailers || []).map((retailer) => `<tr><td>${escapeHtml(retailer.name)}</td><td>${escapeHtml(routeName(data, retailer.route_id))}</td><td>${escapeHtml(retailer.address || "-")}</td><td>${escapeHtml(retailer.aliases?.join(", ") || "-")}</td><td>${retailer.active !== false ? "Active" : "Inactive"}</td></tr>`).join("");
    tabContent = `
      <div class="card half">
        <h2>Create Retailer / Shop</h2>
        <form method="post" action="/setup/retailers?tab=retailers">
          <label>Shop Name <input name="name" placeholder="Lucky Store" required></label>
          <label>Route <select name="route_id">${routeOptions}</select></label>
          <label>Address <input name="address" placeholder="Market road, near temple"></label>
          <label>Aliases <input name="aliases" placeholder="Lucky Kirana, Lucky Stores"></label>
          <button class="button primary">Create retailer</button>
        </form>
      </div>
      <div class="card">
        <h2>Retailers / Shops</h2>
        <table><thead><tr><th>Shop</th><th>Route</th><th>Address</th><th>Aliases</th><th>Status</th></tr></thead><tbody>${retailers}</tbody></table>
      </div>`;
  }

  const body = `
    <section class="grid page-setup">
      <div class="card full">
        <h1>Business Setup</h1>
        <p class="muted">Company context, people, routes, vehicles, and product defaults used by the daily operations loop.</p>
        ${tabNav}
      </div>
      <div class="setup-content-container grid fade-in">
        ${tabContent}
      </div>
    </section>`;
    
  return layout(user, "/setup", "Setup", body, url);
}

function assignmentsPage(data, user, url) {
  domain.assertRole(user, ["owner", "supervisor"]);
  const routeOptions = data.routes.filter((item) => item.active).map((item) => option(item.id, item.name)).join("");
  const vehicleOptions = data.vehicles.filter((item) => item.active).map((item) => option(item.id, `${item.name} ${item.registration_number}`)).join("");
  const employeeOptions = data.employees.filter((item) => ["driver", "salesperson", "warehouse"].includes(item.role_type)).map((item) => option(item.id, `${item.name} (${item.role_type})`)).join("");
  const helperOptions = `<option value="">No helper</option>${employeeOptions}`;
  const supervisorOptions = data.employees.filter((item) => ["supervisor", "owner", "admin"].includes(item.role_type)).map((item) => option(item.id, `${item.name} (${item.role_type})`, user.employee_id)).join("");
  const rows = data.daily_assignments.slice().reverse().map((assignment) => `<tr><td>${escapeHtml(assignment.date)}</td><td>${escapeHtml(assignment.coverage_name || routeName(data, assignment.route_id))}</td><td>${escapeHtml(vehicleName(data, assignment.vehicle_id))}</td><td>${escapeHtml(employeeName(data, assignment.assigned_employee_id))}</td><td>${escapeHtml(employeeName(data, assignment.helper_employee_id))}</td><td>${escapeHtml(employeeName(data, assignment.supervisor_id))}</td><td>${badge(assignment.status)}</td><td>${money(assignment.collection_target_amount)}</td></tr>`).join("");
  const stockRows = (data.stock_movements || []).filter((item) => item.movement_type === "inward").slice().reverse().map((item) => `<tr><td>${escapeHtml(item.created_at.slice(0, 10))}</td><td>${escapeHtml(item.product_description)}</td><td>${escapeHtml(`${item.quantity} ${item.unit}`)}</td><td>${escapeHtml(item.storage_zone || "-")}</td><td>${escapeHtml(item.source_ref || "-")}</td></tr>`).join("");
  const body = `
    <section class="grid">
      <div class="card"><h1>Daily Auto Dispatch</h1><p class="muted">Assign auto, driver, helper, and coverage. Record company stock inward before dispatch loading.</p></div>
      <div class="card half"><h2>Create Dispatch</h2><form method="post" action="/assignments"><label>Date <input type="date" name="date" value="${domain.today()}" required></label><label>Coverage / Route <select name="route_id">${routeOptions}</select></label><label>Coverage Name <input name="coverage_name" placeholder="Auto 1 Bowenpally coverage"></label><label>Coverage Notes <textarea name="coverage_notes" placeholder="Flexible area, urgent shops, notes"></textarea></label><label>Vehicle / Auto <select name="vehicle_id">${vehicleOptions}</select></label><label>Driver / Employee <select name="assigned_employee_id">${employeeOptions}</select></label><label>Helper Optional <select name="helper_employee_id">${helperOptions}</select></label><label>Supervisor <select name="supervisor_id">${supervisorOptions}</select></label><label>Collection Target Optional <input name="collection_target_amount" inputmode="decimal" placeholder="0"></label><label>Notes <textarea name="notes"></textarea></label><button>Create dispatch</button></form></div>
      <div class="card half"><h2>Record Stock Inward</h2><form method="post" action="/stock/inward">${productSelect(data)}<label>Manual Product / Package <input name="product_description" placeholder="Use only if product is not listed"></label><label>Quantity Received <input name="quantity" inputmode="decimal" required></label><label>Unit <select name="unit">${["case", "box", "packet", "piece"].map((unit) => option(unit, unit)).join("")}</select></label><label>Storage Zone <select name="storage_zone">${["shaded", "AC", "returns/quarantine"].map((zone) => option(zone, zone)).join("")}</select></label><label>Damaged Quantity Optional <input name="damaged_quantity" inputmode="decimal" placeholder="0"></label><label>Invoice / Challan Ref <input name="source_ref"></label><label>Approx Value Optional <input name="value" inputmode="decimal"></label><label>Notes <textarea name="notes"></textarea></label><button>Record stock inward</button></form></div>
      <div class="card"><h2>Dispatches</h2><table><thead><tr><th>Date</th><th>Coverage</th><th>Vehicle</th><th>Driver</th><th>Helper</th><th>Supervisor</th><th>Status</th><th>Target</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="card"><h2>Stock Inward Ledger</h2><table><thead><tr><th>Date</th><th>Product</th><th>Quantity</th><th>Zone</th><th>Ref</th></tr></thead><tbody>${stockRows}</tbody></table></div>
    </section>${productDefaultsScript()}`;
  return layout(user, "/assignments", "Assignments", body, url);
}

function summaryPill(label, value, tone = "") {
  return `<div class="summary-pill ${escapeHtml(tone)}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
}

function dateLabel(date) {
  return new Date(`${date}T00:00:00`).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short"
  });
}

function hasQuantity(map) {
  return Object.values(map || {}).some((amount) => Number(amount) > 0);
}

function attendanceForToday(data, user) {
  return data.attendance_events.find((item) => item.employee_id === user.employee_id && item.date === domain.today()) || null;
}

function latestHandoverForAssignment(data, assignmentId) {
  return data.cash_handovers.filter((item) => item.assignment_id === assignmentId).slice(-1)[0] || null;
}

function routeSessionForAssignment(data, assignmentId) {
  return data.route_sessions.find((item) => item.assignment_id === assignmentId && item.status === "active")
    || data.route_sessions.filter((item) => item.assignment_id === assignmentId).slice(-1)[0]
    || null;
}

function driverStage(assignment, session, handover, attendance, summary) {
  if (assignment.status.startsWith("closed") || assignment.status === "ended" || handover?.status?.startsWith("verified")) return 4;
  if (assignment.status === "active" || session?.status === "active") return 3;
  if (attendance && hasQuantity(summary?.stock?.loaded)) return 2;
  if (attendance) return 1;
  return 0;
}

function stageBar(currentStage) {
  const stages = [
    [1, "Ready"],
    [2, "Load"],
    [3, "Route"],
    [4, "Close"]
  ];
  return `
    <div class="stage-bar" aria-label="Dispatch progress">
      ${stages.map(([index, label], position) => `
        <div class="stg ${index < currentStage ? "done" : index === currentStage ? "active" : ""}">
          <div class="stg-dot">${index < currentStage ? "✓" : index}</div>
          <span class="stg-lbl">${escapeHtml(label)}</span>
        </div>
        ${position < stages.length - 1 ? `<div class="stg-line ${index < currentStage ? "filled" : ""}"></div>` : ""}
      `).join("")}
    </div>
  `;
}

function employeeDispatchHeader(data, user, assignment, summary, context) {
  const confirmed = Boolean(assignment.packages_confirmed_at);
  const supervisor = employeeName(data, assignment.supervisor_id);
  const helper = assignment.helper_employee_id ? employeeName(data, assignment.helper_employee_id) : "None";
  return `
    <div class="driver-field-topbar">
      <span class="field-title">Field Companion</span>
      <span class="drv-pill">${escapeHtml(user.name)}</span>
    </div>
    ${stageBar(context.stage)}
    <section class="driver-hero-card">
      <div>
        <span class="eyebrow">Today · ${escapeHtml(dateLabel(assignment.date))}</span>
        <h1>${escapeHtml(vehicleName(data, assignment.vehicle_id))}</h1>
        <p>${escapeHtml(assignment.coverage_name || routeName(data, assignment.route_id))}</p>
      </div>
      <div class="assignment-list">
        <div><span>Supervisor</span><strong>${escapeHtml(supervisor)}</strong></div>
        <div><span>Helper</span><strong>${escapeHtml(helper)}</strong></div>
        <div><span>Dispatch</span>${badge(assignment.status)}</div>
        <div><span>Packages</span>${confirmed ? '<span class="status good">confirmed</span>' : '<span class="status warn">pending</span>'}</div>
      </div>
      <div class="field-summary-strip">
        ${summaryPill("Loaded", qty(summary.stock.loaded))}
        ${summaryPill("Delivered", qty(summary.stock.delivered))}
        ${summaryPill("Cash", money(summary.cashReported))}
        ${summaryPill("Handover", context.handover ? context.handover.status : "not sent", context.handover ? "warn" : "")}
      </div>
    </section>
  `;
}

function primaryActionForm(assignment, summary, context) {
  const assignmentInput = `<input type="hidden" name="assignment_id" value="${escapeHtml(assignment.id)}">`;
  const hasLoadedStock = hasQuantity(summary.stock.loaded);
  if (!context.attendance) {
    return `
      <form method="post" action="/employee/attendance" class="driver-primary-form">
        ${assignmentInput}
        <button class="driver-primary-button" type="submit">Mark Attendance & Continue</button>
      </form>
    `;
  }
  if (!hasLoadedStock) {
    return `<a class="driver-primary-button" href="#loading">Record Loaded Stock</a>`;
  }
  if (!assignment.packages_confirmed_at) {
    return `
      <form method="post" action="/employee/confirm-packages" class="driver-primary-form">
        ${assignmentInput}
        <button class="driver-primary-button" type="submit">Confirm Packages Taken</button>
      </form>
    `;
  }
  if (assignment.status === "planned") {
    return `
      <form method="post" action="/employee/start" class="driver-primary-form">
        ${assignmentInput}
        <button class="driver-primary-button" type="submit">Start Dispatch</button>
      </form>
    `;
  }
  if (assignment.status === "active" && context.handover?.status === "submitted") {
    return `
      <form method="post" action="/employee/end" class="driver-primary-form">
        ${assignmentInput}
        <button class="driver-primary-button" type="submit">End Dispatch</button>
      </form>
    `;
  }
  if (assignment.status === "active") {
    return `<a class="driver-primary-button" href="#delivery">Continue Shop Visits</a>`;
  }
  if (assignment.status === "ended" && context.handover?.status === "submitted") {
    return `<div class="waiting-card"><strong>Waiting for cashier verification</strong><span>Cashier can now see this handover in the pending list.</span></div>`;
  }
  if (assignment.status === "ended" || summary.cashPending > 0) {
    return `
      <form method="post" action="/employee/handover" class="driver-primary-form">
        ${assignmentInput}
        <label class="handover-inline">Cash to hand over <input name="reported_amount" inputmode="decimal" value="${escapeHtml(domain.rupees(summary.cashPending || summary.cashReported))}" required></label>
        <button class="driver-primary-button" type="submit">Hand Over Cash</button>
      </form>
    `;
  }
  return `<div class="waiting-card good"><strong>Dispatch state is up to date</strong><span>No immediate driver action required.</span></div>`;
}

function employeePrimaryAction(data, assignment, summary, context) {
  const title = !context.attendance
    ? "Check in first"
    : !hasQuantity(summary.stock.loaded)
      ? "Load confirmation needed"
      : !assignment.packages_confirmed_at
        ? "Ready to confirm load"
        : assignment.status === "planned"
          ? "Ready to start route"
          : assignment.status === "active"
            ? "Route in progress"
            : "Close-out state";
  return `
    <section class="primary-action-card">
      <div>
        <span class="eyebrow dark">Next Action</span>
        <h2>${escapeHtml(title)}</h2>
        <p>${escapeHtml(context.nextNote)}</p>
      </div>
      ${primaryActionForm(assignment, summary, context)}
    </section>
  `;
}

function secondaryDriverActions() {
  return `
    <nav class="secondary-driver-actions" aria-label="Secondary driver actions">
      <a href="#expense">Record Expense</a>
      <a href="#problem">Report Problem</a>
      <a href="#dispatch-summary">View Summary</a>
    </nav>
  `;
}

function employeeSummaryPanel(data, assignment, summary, context) {
  return `
    <section class="driver-summary-panel" id="dispatch-summary">
      <div class="panel-head compact">
        <div>
          <h2>Dispatch Summary</h2>
          <p class="muted small">All totals are calculated from stored domain records.</p>
        </div>
      </div>
      <div class="driver-detail-grid">
        <div><span>Auto / Vehicle</span><strong>${escapeHtml(vehicleName(data, assignment.vehicle_id))}</strong></div>
        <div><span>Coverage / Beat</span><strong>${escapeHtml(assignment.coverage_name || routeName(data, assignment.route_id))}</strong></div>
        <div><span>Attendance</span><strong>${context.attendance ? "Marked" : "Pending"}</strong></div>
        <div><span>Session</span><strong>${escapeHtml(context.session?.status || "not started")}</strong></div>
        <div><span>Loaded Stock</span><strong>${escapeHtml(qty(summary.stock.loaded))}</strong></div>
        <div><span>Delivered Stock</span><strong>${escapeHtml(qty(summary.stock.delivered))}</strong></div>
        <div><span>Returned Stock</span><strong>${escapeHtml(qty(summary.stock.returned))}</strong></div>
        <div><span>Stock Difference</span><strong>${escapeHtml(qty(summary.stock.difference))}</strong></div>
        <div><span>Cash Reported</span><strong>${money(summary.cashReported)}</strong></div>
        <div><span>UPI Pending</span><strong>${money(summary.upiPending)}</strong></div>
        <div><span>Credit</span><strong>${money(summary.creditRecorded)}</strong></div>
        <div><span>Cash Handover</span><strong>${escapeHtml(context.handover?.status || "not submitted")}</strong></div>
      </div>
    </section>
  `;
}

function nextActionNote(assignment, summary, context) {
  if (!context.attendance) return "This marks only your own attendance from the logged-in session.";
  if (!hasQuantity(summary.stock.loaded)) return "Loaded stock is required before package confirmation can be saved.";
  if (!assignment.packages_confirmed_at) return "Confirm that the auto load is physically with you before dispatch starts.";
  if (assignment.status === "planned") return "Packages are confirmed. Start the dispatch when you leave for the market.";
  if (assignment.status === "active" && context.handover?.status === "submitted") return "Cash handover is submitted. End the dispatch when market work is finished.";
  if (assignment.status === "active") return "Record shop work from the route forms below. The next stage will replace this with the shop drawer.";
  if (assignment.status === "ended" && context.handover?.status === "submitted") return "The cashier screen now has this handover pending verification.";
  if (assignment.status === "ended" || summary.cashPending > 0) return "Submit the cash amount you are physically handing to the cashier.";
  return "Refresh after supervisor or cashier action to see the latest state.";
}

function taskPanel(id, title, hint, content) {
  return `
    <section class="task-panel" id="${escapeHtml(id)}">
      <div class="task-panel-head">
        <div>
          <h2>${escapeHtml(title)}</h2>
          <p>${escapeHtml(hint)}</p>
        </div>
        <a href="#dispatch-summary">Summary</a>
      </div>
      ${content}
    </section>
  `;
}

function employeeActionForms(data, assignment) {
  const assignmentInput = `<input type="hidden" name="assignment_id" value="${escapeHtml(assignment.id)}">`;
  return `
    <div class="task-list driver-task-dock">
      ${taskPanel("loading", "Record Loaded Stock", "Use this if the loaded packages are not already recorded.", `<form method="post" action="/employee/loading">${assignmentInput}${productSelect(data)}<label>Manual Product / Package <input name="product_description" placeholder="Use only if product is not listed"></label><div class="form-row"><label>Quantity Loaded <input name="quantity" inputmode="decimal" required></label><label>Unit <select name="unit">${["case", "box", "packet", "piece"].map((unit) => option(unit, unit)).join("")}</select></label></div><label>Approx Value Optional <input name="value" inputmode="decimal"></label><label>Notes <textarea name="notes"></textarea></label><button>Save loaded stock</button></form>`)}
      ${taskPanel("delivery", "Record Shop Delivery", "One stop at a time. Delivered count updates stock delivered.", `<form method="post" action="/employee/delivery">${assignmentInput}<label>Shop / Retailer <input name="retailer_name" required></label><label>Status <select name="delivery_status">${["delivered", "partially_delivered", "shop_closed", "rejected", "rescheduled"].map((status) => option(status, status)).join("")}</select></label>${productSelect(data)}<label>Manual Product / Package Optional <input name="product_description" placeholder="Use only if product is not listed"></label><div class="form-row"><label>Delivered Count Optional <input name="packages_delivered_count" inputmode="decimal"></label><label>Unit <select name="unit">${["case", "box", "packet", "piece"].map((unit) => option(unit, unit)).join("")}</select></label></div><label>Delivered Value Optional <input name="delivered_value" inputmode="decimal"></label><label>Notes <textarea name="notes"></textarea></label><button>Save delivery</button></form>`)}
      ${taskPanel("collection", "Record Collection", "Cash creates responsibility. UPI stays pending until office verifies.", `<form method="post" action="/employee/collection">${assignmentInput}<label>Retailer <input name="retailer_name" required></label><label>Amount <input name="amount" inputmode="decimal" required></label><label>Payment Method <select name="payment_method">${["cash", "upi", "cheque", "credit"].map((m) => option(m, m)).join("")}</select></label><label>Proof Note <input name="proof_note" placeholder="screenshot, cheque no, optional"></label><label>Notes <textarea name="notes"></textarea></label><button>Save collection</button></form>`)}
      ${taskPanel("return", "Record Return", "Returned stock remains pending until office verifies it.", `<form method="post" action="/employee/return">${assignmentInput}<label>Retailer <input name="retailer_name" required></label>${productSelect(data)}<label>Manual Product / Package <input name="product_description" placeholder="Use only if product is not listed"></label><div class="form-row"><label>Quantity <input name="quantity" inputmode="decimal" required></label><label>Unit <select name="unit">${["case", "box", "packet", "piece"].map((unit) => option(unit, unit)).join("")}</select></label></div><label>Reason <select name="reason">${["expired", "damaged", "shop_rejected", "wrong_item", "old_stock_return", "other"].map((reason) => option(reason, reason)).join("")}</select></label><label>Proof Note <input name="proof_note" placeholder="photo placeholder"></label><label>Notes <textarea name="notes"></textarea></label><button>Save return</button></form>`)}
      ${taskPanel("expense", "Record Expense", "Fuel, repair, loading, parking, or other route cost.", `<form method="post" action="/employee/expense">${assignmentInput}<label>Category <input name="category" placeholder="diesel" required></label><label>Amount <input name="amount" inputmode="decimal" required></label><label>Proof Note <input name="proof_note" placeholder="bill number optional"></label><label>Notes <textarea name="notes"></textarea></label><button>Save expense</button></form>`)}
      ${taskPanel("problem", "Report Problem", "Problems should not stay only in WhatsApp or memory.", `<form method="post" action="/employee/problem">${assignmentInput}<label>Problem Type <select name="problem_type">${["payment_issue", "retailer_dispute", "shop_closed", "delivery_failed", "stock_shortage", "damaged_goods", "vehicle_issue", "cash_difference", "other"].map((m) => option(m, m)).join("")}</select></label><label>Title <input name="title" required></label><label>Description <textarea name="description"></textarea></label><button>Report problem</button></form>`)}
      ${taskPanel("handover", "Hand Over Cash", "Enter the cash you are handing to the cashier.", `<form method="post" action="/employee/handover">${assignmentInput}<label>Amount handed over <input name="reported_amount" inputmode="decimal" required></label><label>Notes <textarea name="notes"></textarea></label><button>Submit handover</button></form>`)}
    </div>${productDefaultsScript()}
  `;
}

function activityItem(title, meta, value = "") {
  return `<div class="recent-item"><div><strong>${escapeHtml(title)}</strong><span>${meta}</span></div>${value ? `<b>${escapeHtml(value)}</b>` : ""}</div>`;
}

function emptyActivity(label) {
  return `<div class="recent-empty">${escapeHtml(label)}</div>`;
}

function employeeRecentActivity(data, assignment) {
  const loaded = (data.stock_movements || []).filter((item) => item.assignment_id === assignment.id && item.movement_type === "loaded_to_dispatch");
  const deliveries = (data.delivery_stops || []).filter((item) => item.assignment_id === assignment.id);
  const collections = data.collections.filter((item) => item.assignment_id === assignment.id);
  const returns = (data.returns || []).filter((item) => item.assignment_id === assignment.id);
  const expenses = data.expenses.filter((item) => item.assignment_id === assignment.id);
  const problems = data.problems.filter((item) => item.assignment_id === assignment.id);
  return `
    <section class="recent-list" aria-label="Recent activity">
      <h2>Recent Activity</h2>
      <div class="recent-group">
        <h3>Loaded Stock</h3>
        ${loaded.length ? loaded.slice(-4).reverse().map((item) => activityItem(item.product_description, `${escapeHtml(item.notes || "Loaded into auto")}`, `${item.quantity} ${item.unit}`)).join("") : emptyActivity("No loaded stock yet")}
      </div>
      <div class="recent-group">
        <h3>Deliveries</h3>
        ${deliveries.length ? deliveries.slice(-5).reverse().map((item) => activityItem(item.retailer_name, badge(item.delivery_status), item.packages_delivered_count ? `${item.packages_delivered_count} ${item.unit}` : "")).join("") : emptyActivity("No shop deliveries yet")}
      </div>
      <div class="recent-group">
        <h3>Collections</h3>
        ${collections.length ? collections.slice(-5).reverse().map((item) => activityItem(item.retailer_name, badge(item.payment_method), money(item.amount))).join("") : emptyActivity("No collections yet")}
      </div>
      <div class="recent-group">
        <h3>Returns</h3>
        ${returns.length ? returns.slice(-4).reverse().map((item) => activityItem(item.product_description, `${escapeHtml(item.retailer_name)} · ${badge(item.status)}`, `${item.quantity} ${item.unit}`)).join("") : emptyActivity("No returns yet")}
      </div>
      <div class="recent-group">
        <h3>Expenses & Problems</h3>
        ${[...expenses.map((item) => activityItem(item.category, badge(item.status), money(item.amount))), ...problems.map((item) => activityItem(item.title, badge(item.status), item.problem_type))].slice(-5).reverse().join("") || emptyActivity("No expenses or problems yet")}
      </div>
    </section>
  `;
}

function prototypeDriverTopBar(user) {
  return `
    <div class="drv-topbar">
      <span class="drv-topbar-title">Field Companion</span>
      <span class="drv-pill">${escapeHtml(user.name)}</span>
    </div>
  `;
}

function prototypeStageBar(currentStage) {
  const stages = [
    [1, "Ready"],
    [2, "Load"],
    [3, "Route"],
    [4, "Close"]
  ];
  return `
    <div class="stage-bar" aria-label="Dispatch progress">
      ${stages.map(([index, label], position) => `
        <div class="stg ${index < currentStage ? "done" : index === currentStage ? "active" : ""}">
          <div class="stg-dot">${index < currentStage ? "✓" : index}</div>
          <span class="stg-lbl">${escapeHtml(label)}</span>
        </div>
        ${position < stages.length - 1 ? `<div class="stg-line ${index < currentStage ? "filled" : ""}"></div>` : ""}
      `).join("")}
    </div>
  `;
}

function prototypeAssignmentCard(data, assignment) {
  const supervisor = employeeName(data, assignment.supervisor_id);
  const helper = assignment.helper_employee_id ? employeeName(data, assignment.helper_employee_id) : "None";
  return `
    <div class="fcard asgn-card">
      <div class="fcard-h">Today's Assignment</div>
      <div class="asgn-r"><span class="asgn-l">Route</span><span class="asgn-v">${escapeHtml(assignment.coverage_name || routeName(data, assignment.route_id))}</span></div>
      <div class="asgn-r"><span class="asgn-l">Vehicle</span><span class="asgn-v">${escapeHtml(vehicleName(data, assignment.vehicle_id))}</span></div>
      <div class="asgn-r"><span class="asgn-l">Helper</span><span class="asgn-v">${escapeHtml(helper)}</span></div>
      <div class="asgn-r"><span class="asgn-l">Supervisor</span><span class="asgn-v">${escapeHtml(supervisor)}</span></div>
      <div class="asgn-r"><span class="asgn-l">Target</span><span class="asgn-v asgn-accent">${money(assignment.collection_target_amount)}</span></div>
    </div>
  `;
}

function prototypeAttendanceCard(context) {
  const marked = Boolean(context.attendance);
  return `
    <div class="fcard att-card ${marked ? "marked" : ""}">
      <span class="att-ic">${marked ? "✓" : "•"}</span>
      <span class="att-txt">${marked ? "Attendance marked" : "Attendance not marked"}</span>
    </div>
  `;
}

function prototypeStage0(data, user, assignment, context) {
  const assignmentInput = `<input type="hidden" name="assignment_id" value="${escapeHtml(assignment.id)}">`;
  return `
    <div id="drv-s0" class="drv-stage active">
      <div class="drv-scroll">
        <h2 class="greet welcome-title">Welcome</h2>
        <p class="hint welcome-copy">Confirm today's route setup before starting.</p>
        <div class="fcard">
          <div class="fcard-h">Check-in Setup</div>
          <div class="onboard-form">
            <div class="form-row-vert">
              <label class="inp-lbl setup-label">Your Profile Name</label>
              <div class="welcome-val-box">${escapeHtml(user.name)}</div>
            </div>
            <div class="form-row-vert">
              <label class="inp-lbl setup-label">Assigned Auto-Rickshaw</label>
              <div class="welcome-val-box">${escapeHtml(vehicleName(data, assignment.vehicle_id))}</div>
            </div>
            <div class="form-row-vert">
              <label class="inp-lbl setup-label">Assigned Route / Beat</label>
              <div class="welcome-val-box">${escapeHtml(assignment.coverage_name || routeName(data, assignment.route_id))}</div>
            </div>
            <div class="form-row-vert">
              <label class="inp-lbl setup-label">Helper Assigned</label>
              <div class="welcome-val-box">${escapeHtml(assignment.helper_employee_id ? employeeName(data, assignment.helper_employee_id) : "— None —")}</div>
            </div>
          </div>
        </div>
      </div>
      <div class="drv-footer">
        <form method="post" action="/employee/attendance" class="driver-primary-form">
          ${assignmentInput}
          <button class="btn-go" type="submit">Check In & Start Day →</button>
        </form>
      </div>
    </div>
  `;
}

function prototypeStage1(data, user, assignment, context) {
  const assignmentInput = `<input type="hidden" name="assignment_id" value="${escapeHtml(assignment.id)}">`;
  return `
    <div id="drv-s1" class="drv-stage active">
      <div class="drv-scroll">
        <h2 class="greet">Good morning, ${escapeHtml(user.name)}</h2>
        ${prototypeAssignmentCard(data, assignment)}
        ${prototypeAttendanceCard(context)}
      </div>
      <div class="drv-footer">
        <form method="post" action="/employee/attendance" class="driver-primary-form">
          ${assignmentInput}
          <button class="btn-go" type="submit">${context.attendance ? "Go to Loading →" : "Mark Attendance & Continue →"}</button>
        </form>
      </div>
    </div>
  `;
}

function prototypeStage2(data, user, assignment, summary, context) {
  const assignmentInput = `<input type="hidden" name="assignment_id" value="${escapeHtml(assignment.id)}">`;
  const loadedItems = loadedItemsForAssignment(data, assignment.id);
  const loadList = loadedItems.length
    ? loadedItems.map((item) => `
        <div class="ld-item conf">
          <label class="ld-lbl"><input type="checkbox" class="ld-cb" checked disabled><span class="ld-name">${escapeHtml(item.name)}</span></label>
          <div class="ld-qty"><span class="ld-inp">${escapeHtml(item.qty)}</span><span class="ld-unit">${escapeHtml(item.unit)}</span></div>
        </div>
      `).join("")
    : `<div class="empty-note">No loaded stock recorded yet. Use Record Loaded Stock below.</div>`;
  const primaryButton = loadedItems.length
    ? `<form method="post" action="/employee/confirm-start" class="driver-primary-form">${assignmentInput}<button class="btn-go" type="submit">Confirm Load & Start →</button></form>`
    : `<a class="btn-go" href="#loading">Record Loaded Stock →</a>`;
  return `
    <div id="drv-s2" class="drv-stage active">
      <div class="drv-scroll">
        <h2>Confirm auto load</h2>
        <p class="hint">Confirm the stock loaded into your auto before starting the route.</p>
        <div class="fcard">${loadList}</div>
      </div>
      <div class="drv-footer">${primaryButton}</div>
    </div>
  `;
}

function shopStateForRetailers(data, assignment, retailers) {
  const stops = (data.delivery_stops || []).filter((item) => item.assignment_id === assignment.id);
  const collections = (data.collections || []).filter((item) => item.assignment_id === assignment.id && item.status !== "voided");
  const returns = (data.returns || []).filter((item) => item.assignment_id === assignment.id);
  const problems = (data.problems || []).filter((item) => item.assignment_id === assignment.id);
  const state = {};
  for (const retailer of retailers) {
    const retailerStops = stops.filter((item) => item.retailer_id === retailer.id);
    const latestStop = retailerStops.slice(-1)[0];
    const retailerCollections = collections.filter((item) => item.retailer_id === retailer.id);
    const retailerReturns = returns.filter((item) => item.retailer_id === retailer.id);
    const retailerProblems = problems.filter((item) => item.retailer_id === retailer.id);
    state[retailer.id] = {
      status: latestStop ? latestStop.delivery_status : "pending",
      cash: retailerCollections.filter((item) => item.payment_method === "cash").reduce((sum, item) => sum + item.amount, 0),
      upi: retailerCollections.filter((item) => item.payment_method === "upi").reduce((sum, item) => sum + item.amount, 0),
      credit: retailerCollections.filter((item) => item.payment_method === "credit").reduce((sum, item) => sum + item.amount, 0),
      hasStop: retailerStops.length > 0,
      hasReturn: retailerReturns.length > 0,
      hasProblem: retailerProblems.length > 0
    };
  }
  return state;
}

function renderShopList(retailers, state) {
  const nextRetailer = retailers.find((retailer) => !state[retailer.id]?.hasStop);
  const visited = retailers.filter((retailer) => state[retailer.id]?.hasStop).length;
  const listHtml = retailers.map((retailer) => {
    const s = state[retailer.id] || { status: "pending", cash: 0, upi: 0, credit: 0 };
    const statusClass = s.status === "delivered" ? "visited" : s.status === "rejected" ? "refused" : s.status === "shop_closed" ? "closed-s" : "";
    const icon = s.status === "delivered" ? "✓" : s.status === "rejected" ? "✗" : s.status === "shop_closed" ? "—" : "▸";
    const isNext = nextRetailer && nextRetailer.id === retailer.id;
    const totalMoney = s.cash + s.upi + s.credit;
    return `
      <div class="shop-row ${statusClass} ${isNext ? "next" : ""}" data-retailer-id="${escapeHtml(retailer.id)}" data-retailer-name="${escapeHtml(retailer.name)}">
        <span class="shop-ic">${icon}</span>
        <div class="shop-info">
          <span class="shop-nm">${escapeHtml(retailer.name)}</span>
          <span class="shop-ad">${escapeHtml(retailer.address)}</span>
        </div>
        <span class="shop-amt">${totalMoney > 0 ? money(totalMoney) : ""}</span>
      </div>
    `;
  }).join("");
  return { listHtml, visited, nextRetailer };
}

function renderShopDrawer(assignment, retailers, loadedItems) {
  const productsJson = JSON.stringify(loadedItems);
  const retailersJson = JSON.stringify(retailers.map((r) => ({ id: r.id, name: r.name, address: r.address })));
  const stepperRows = (loadedItems || []).map((item) => `
    <div class="stp-row" data-product-id="${escapeHtml(item.id || "")}" data-product-name="${escapeHtml(item.name)}" data-unit="${escapeHtml(item.unit)}">
      <span class="stp-name">${escapeHtml(item.name)}</span>
      <div class="stepper">
        <button type="button" class="stp-btn stp-m">−</button>
        <span class="stp-val" data-qty="0">0</span>
        <button type="button" class="stp-btn stp-p">+</button>
      </div>
    </div>
  `).join("");
  return `
    <div id="d-overlay" class="d-overlay"></div>
    <div id="shop-drawer" class="shop-drawer">
      <div class="d-grab"><div class="d-handle"></div></div>
      <div class="d-scroll">
        <div class="d-head">
          <div>
            <h3 id="d-name">Shop</h3>
            <p class="hint" id="d-addr">Address</p>
          </div>
          <span class="d-badge" id="d-badge">Pending</span>
        </div>
        <div class="d-sec">
          <div class="sec-lbl">WHAT HAPPENED?</div>
          <div class="pills">
            <button type="button" class="pill on" data-status="delivered" id="pill-delivered"><span>✓</span> Delivered</button>
            <button type="button" class="pill" data-status="refused" id="pill-refused"><span>✗</span> Refused</button>
            <button type="button" class="pill" data-status="closed" id="pill-closed"><span>•</span> Closed</button>
          </div>
        </div>
        <div class="d-sec" id="del-sec">
          <div class="sec-lbl">ITEMS DELIVERED</div>
          <div id="del-items">${stepperRows || '<div class="empty-note">No loaded products. Record load first.</div>'}</div>
        </div>
        <div class="d-sec" id="col-sec">
          <div class="sec-lbl">COLLECTION</div>
          <div class="pay-tabs">
            <button type="button" class="ptab on" data-method="cash">Cash</button>
            <button type="button" class="ptab" data-method="upi">UPI</button>
            <button type="button" class="ptab" data-method="credit">Credit</button>
          </div>
          <div class="money-wrap"><span class="rupee">₹</span><input type="number" id="col-amt" class="money-inp" placeholder="0"></div>
          <p class="pay-hint" id="pay-hint"></p>
        </div>
        <div class="d-sec coll" id="ret-sec">
          <button type="button" class="coll-head" id="ret-tog"><span class="sec-lbl">RETURN</span><span class="caret">▸</span></button>
          <div class="coll-body" id="ret-body">
            <div id="ret-items">${stepperRows || '<div class="empty-note">No loaded products.</div>'}</div>
            <div class="tags" id="ret-tags">
              <button type="button" class="tag" data-reason="expired">Expired</button>
              <button type="button" class="tag" data-reason="damaged">Damaged</button>
              <button type="button" class="tag" data-reason="shop_rejected">Rejected</button>
              <button type="button" class="tag" data-reason="wrong_item">Wrong Item</button>
            </div>
          </div>
        </div>
        <div class="d-sec coll" id="prob-sec">
          <button type="button" class="coll-head" id="prob-tog"><span class="sec-lbl">FLAG PROBLEM</span><span class="caret">▸</span></button>
          <div class="coll-body" id="prob-body">
            <div class="tags">
              <button type="button" class="tag" data-problem="payment_issue">Payment Issue</button>
              <button type="button" class="tag" data-problem="shop_closed">Shop Closed</button>
              <button type="button" class="tag" data-problem="retailer_dispute">Dispute</button>
              <button type="button" class="tag" data-problem="other">Other</button>
            </div>
            <textarea id="prob-notes" class="notes" placeholder="Describe... (optional)"></textarea>
          </div>
        </div>
      </div>
      <div class="d-actions">
        <button type="button" class="btn-cancel" id="btn-d-cancel">Cancel</button>
        <button type="button" class="btn-go" id="btn-d-save">Save & Next →</button>
      </div>
      <script type="application/json" id="drawer-products">${escapeHtml(productsJson)}</script>
      <script type="application/json" id="drawer-retailers">${escapeHtml(retailersJson)}</script>
      <script type="application/json" id="drawer-assignment">${escapeHtml(JSON.stringify({ id: assignment.id }))}</script>
    </div>
  `;
}

function prototypeStage3(data, user, assignment, summary, context) {
  const assignmentInput = `<input type="hidden" name="assignment_id" value="${escapeHtml(assignment.id)}">`;
  const retailers = domain.retailersForAssignment(data, assignment);
  const loadedItems = loadedItemsForAssignment(data, assignment.id);
  const state = shopStateForRetailers(data, assignment, retailers);
  const { listHtml, visited, nextRetailer } = renderShopList(retailers, state);
  const totalShops = retailers.length || 1;
  const nextRetailerName = nextRetailer ? escapeHtml(nextRetailer.name) : "";
  return `
    <div id="drv-s3" class="drv-stage active">
      <div class="route-hdr">
        <div class="route-row"><span class="rstat">${visited}/${totalShops} shops</span><span class="rstat rcash">${money(summary.cashReported)} collected</span></div>
        <div class="prog-bar"><div class="prog-fill" style="width:${Math.min((visited / totalShops) * 100, 100)}%"></div></div>
        ${nextRetailer ? `<div class="route-row" style="margin-top:6px"><span class="rstat" style="color:#2563eb">Next: ${nextRetailerName}</span></div>` : ""}
      </div>
      <div class="drv-scroll shop-area" id="shop-list-area">
        ${listHtml}
      </div>
      <div class="drv-footer">
        ${context.handover?.status === "submitted"
          ? `<form method="post" action="/employee/end" class="driver-primary-form">${assignmentInput}<button class="btn-go" type="submit">End Dispatch →</button></form>`
          : `<form method="post" action="/employee/end" class="driver-primary-form">${assignmentInput}<button class="btn-go btn-gold" type="submit" ${visited === 0 ? "disabled" : ""}>End Route & Handover →</button></form>`}
      </div>
      ${renderShopDrawer(assignment, retailers, loadedItems)}
      <script src="/shop-drawer.js"></script>
    </div>
  `;
}

function prototypeStage4(data, user, assignment, summary, context) {
  const assignmentInput = `<input type="hidden" name="assignment_id" value="${escapeHtml(assignment.id)}">`;
  const netHandover = Math.max(0, summary.cashReported - summary.expenseSubmitted);
  const waitingForCashier = context.handover?.status === "submitted";
  if (waitingForCashier) {
    return `
      <div id="drv-s4" class="drv-stage active">
        <div class="drv-scroll drv-center">
          <div class="big-check">⏳</div>
          <h2>Waiting for Cashier</h2>
          <p class="hint">Handover submitted.<br>Cashier will verify the cash count.</p>
          <a class="btn-out" href="/employee">Refresh Status</a>
        </div>
      </div>
    `;
  }
  if (assignment.status.startsWith("closed")) {
    return `
      <div id="drv-s4" class="drv-stage active">
        <div class="drv-scroll drv-center">
          <div class="big-check">✓</div>
          <h2>Dispatch Closed</h2>
          <p class="hint">Supervisor closed this dispatch as ${escapeHtml(assignment.status)}.</p>
        </div>
      </div>
    `;
  }
  return `
    <div id="drv-s4" class="drv-stage active">
      <div class="drv-scroll">
        <div class="fcard done-card"><div class="done-ic">✓</div><h2>Route Complete!</h2><p>${summary.deliveryStops} shops visited</p></div>
        <div class="fcard">
          <div class="fcard-h">Cash to Hand Over</div>
          <div class="cr"><span>Cash collected</span><span class="cg">${money(summary.cashReported)}</span></div>
          <div class="cr"><span>Expenses</span><span class="cx">−${money(summary.expenseSubmitted)}</span></div>
          <hr class="cdiv">
          <div class="cr cr-big"><span>Net handover</span><span class="cgold">${money(netHandover)}</span></div>
          <div class="cr cr-m"><span>UPI reported</span><span>${money(summary.upiPending)}</span></div>
          <div class="cr cr-m"><span>Credit recorded</span><span>${money(summary.creditRecorded)}</span></div>
        </div>
        <div class="fcard">
          <label class="inp-lbl">Cash you're handing over:</label>
          <div class="money-wrap"><span class="rupee">₹</span><input type="number" name="reported_amount" class="money-inp" value="${escapeHtml(domain.rupees(netHandover || summary.cashReported))}" form="ho-form"></div>
        </div>
      </div>
      <div class="drv-footer">
        <form id="ho-form" method="post" action="/employee/handover-end" class="driver-primary-form">${assignmentInput}<button class="btn-go" type="submit">Hand Over Cash →</button></form>
      </div>
    </div>
  `;
}

function prototypeSecondaryActions() {
  return `
    <nav class="secondary-driver-actions" aria-label="Secondary driver actions">
      <a href="#expense">Record Expense</a>
      <a href="#problem">Report Problem</a>
      <a href="#dispatch-summary">View Summary</a>
    </nav>
  `;
}

function prototypeDriverShell(data, user, assignment, summary, context) {
  const stageContent = {
    0: prototypeStage0(data, user, assignment, context),
    1: prototypeStage1(data, user, assignment, context),
    2: prototypeStage2(data, user, assignment, summary, context),
    3: prototypeStage3(data, user, assignment, summary, context),
    4: prototypeStage4(data, user, assignment, summary, context)
  }[context.stage] || prototypeStage1(data, user, assignment, context);
  const showStageBar = context.stage > 0;
  return `
    ${prototypeDriverTopBar(user)}
    ${showStageBar ? prototypeStageBar(context.stage) : ""}
    <div class="drv-body">
      ${stageContent}
    </div>
    ${context.stage > 0 && context.stage < 4 ? prototypeSecondaryActions() : ""}
  `;
}

function employeePage(data, user, url) {
  domain.assertRole(user, ["employee"]);
  const assignment = domain.assignmentForUserToday(data, user);
  if (!assignment) {
    return layout(user, "/employee", "Employee Home", `<div class="mobile-dispatch-shell"><div class="driver-phone-frame"><div class="drv-topbar"><span class="drv-topbar-title">Field Companion</span><span class="drv-pill">${escapeHtml(user.name)}</span></div><div class="empty-driver-state"><h1>No dispatch today</h1><p>Ask the supervisor to create today's auto dispatch.</p></div></div></div>`, url);
  }
  const summary = domain.assignmentSummary(data, assignment.id);
  const handover = latestHandoverForAssignment(data, assignment.id);
  const session = routeSessionForAssignment(data, assignment.id);
  const attendance = attendanceForToday(data, user);
  const context = {
    attendance,
    handover,
    session,
    stage: driverStage(assignment, session, handover, attendance, summary)
  };
  context.nextNote = nextActionNote(assignment, summary, context);
  const body = `
    <section class="mobile-dispatch-shell">
      <div class="driver-phone-frame prototype-shell">
        ${prototypeDriverShell(data, user, assignment, summary, context)}
      </div>
    </section>
  `;
  return layout(user, "/employee", "Employee Home", body, url);
}

function cashierPage(data, user, url) {
  domain.assertRole(user, ["cashier", "owner", "supervisor"]);
  const pending = data.cash_handovers.filter((item) => item.status === "submitted");
  const dashboard = domain.dashboardMetrics(data);
  const pendingCashRows = (data.daily_assignments || []).slice().reverse().map((assignment) => {
    const summary = domain.assignmentSummary(data, assignment.id);
    if (summary.cashPending <= 0) return "";
    return `<tr><td>${escapeHtml(employeeName(data, assignment.assigned_employee_id))}</td><td>${escapeHtml(assignment.coverage_name || routeName(data, assignment.route_id))}</td><td>${badge(assignment.status)}</td><td>${money(summary.cashReported)}</td><td>${money(summary.cashPending)}</td></tr>`;
  }).join("");
  const rows = data.cash_handovers.slice().reverse().map((handover) => {
    const expected = domain.assignmentSummary(data, handover.assignment_id).cashReported;
    const assignment = domain.byId(data, "daily_assignments", handover.assignment_id);
    return `<tr><td>${escapeHtml(employeeName(data, handover.employee_id))}</td><td>${escapeHtml(assignment?.coverage_name || routeName(data, assignment?.route_id))}</td><td>${money(expected)}</td><td>${money(handover.reported_amount)}</td><td>${handover.received_amount === null ? "-" : money(handover.received_amount)}</td><td>${badge(handover.status)}</td><td>${handover.status === "submitted" ? `<form method="post" action="/cashier/verify" class="inline-form"><input type="hidden" name="handover_id" value="${handover.id}"><input name="received_amount" placeholder="received" required><button>Verify</button></form>` : ""}</td></tr>`;
  }).join("");
  const body = `
    <section class="grid">
      <div class="card"><h1>Cashier Verification</h1><p class="muted">Cash reported by employees becomes verified only after cashier confirmation.</p></div>
      ${metric("Pending handovers", pending.length)}
      ${metric("Cash reported", money(dashboard.cashReported), "from shop stops")}
      ${metric("Cash pending", money(dashboard.cashPending), "not verified yet")}
      <div class="card"><h2>Cash Reported From Shop Stops</h2><p class="muted small">Updates as soon as the driver saves a shop stop with cash payment.</p><table><thead><tr><th>Driver</th><th>Dispatch</th><th>Status</th><th>Cash Reported</th><th>Pending</th></tr></thead><tbody>${pendingCashRows || `<tr><td colspan="5">No pending cash from shop stops.</td></tr>`}</tbody></table></div>
      <div class="card"><h2>Cash Handovers</h2><table><thead><tr><th>Employee</th><th>Dispatch</th><th>Expected Cash</th><th>Employee Submitted</th><th>Cashier Received</th><th>Status</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>
    </section>`;
  return layout(user, "/cashier", "Cashier", body, url);
}

function supervisorPage(data, user, url) {
  domain.assertRole(user, ["owner", "supervisor"]);
  const assignmentRows = data.daily_assignments.slice().reverse().map((assignment) => {
    const s = domain.assignmentSummary(data, assignment.id);
    const handover = latestHandoverForAssignment(data, assignment.id);
    return `<tr><td>${escapeHtml(assignment.date)}</td><td>${escapeHtml(assignment.coverage_name || routeName(data, assignment.route_id))}</td><td>${escapeHtml(employeeName(data, assignment.assigned_employee_id))}</td><td>${badge(assignment.status)}</td><td>${escapeHtml(qty(s.stock.loaded))}</td><td>${escapeHtml(qty(s.stock.delivered))}</td><td>${escapeHtml(qty(s.stock.returned))}</td><td>${escapeHtml(qty(s.stock.difference))}</td><td>${money(s.collectionsReported)}</td><td>${handover ? `${badge(handover.status)} ${money(handover.reported_amount)}` : "-"}</td><td>${money(s.cashVerified)}</td><td>${money(s.upiPending)}</td><td>${s.pendingReturns}</td><td>${s.openProblems}</td><td>${s.openExceptions}</td><td><form method="post" action="/supervisor/close" class="inline-form"><input type="hidden" name="assignment_id" value="${assignment.id}"><select name="close_type">${["clean", "pending", "exception"].map((type) => option(type, type)).join("")}</select><button>Close</button></form></td></tr>`;
  }).join("");
  const handoverRows = data.cash_handovers.slice().reverse().map((handover) => {
    const assignment = domain.byId(data, "daily_assignments", handover.assignment_id);
    return `<tr><td>${escapeHtml(employeeName(data, handover.employee_id))}</td><td>${escapeHtml(assignment?.coverage_name || routeName(data, assignment?.route_id))}</td><td>${badge(assignment?.status || "unknown")}</td><td>${money(handover.reported_amount)}</td><td>${badge(handover.status)}</td><td>${handover.received_amount === null ? "Pending cashier" : money(handover.received_amount)}</td></tr>`;
  }).join("");
  const expenseRows = data.expenses.slice().reverse().map((expense) => `<tr><td>${escapeHtml(employeeName(data, expense.employee_id))}</td><td>${escapeHtml(expense.category)}</td><td>${money(expense.amount)}</td><td>${badge(expense.status)}</td><td><form method="post" action="/supervisor/expense" class="inline-form"><input type="hidden" name="expense_id" value="${expense.id}"><select name="status">${["approved", "rejected", "needs_review"].map((status) => option(status, status)).join("")}</select><button>Update</button></form></td></tr>`).join("");
  const problemRows = data.problems.slice().reverse().map((problem) => `<tr><td>${escapeHtml(problem.problem_type)}</td><td>${escapeHtml(problem.title)}</td><td>${escapeHtml(problem.description)}</td><td>${badge(problem.status)}</td><td><form method="post" action="/supervisor/problem" class="inline-form"><input type="hidden" name="problem_id" value="${problem.id}"><select name="status">${["assigned", "resolved", "closed"].map((status) => option(status, status)).join("")}</select><button>Update</button></form></td></tr>`).join("");
  const returnRows = (data.returns || []).slice().reverse().map((returned) => `<tr><td>${escapeHtml(employeeName(data, returned.employee_id))}</td><td>${escapeHtml(returned.retailer_name)}</td><td>${escapeHtml(returned.product_description)}</td><td>${escapeHtml(`${returned.quantity} ${returned.unit}`)}</td><td>${badge(returned.reason)}</td><td>${badge(returned.status)}</td><td><form method="post" action="/supervisor/return" class="inline-form"><input type="hidden" name="return_id" value="${returned.id}"><select name="status">${["received_by_office", "classified", "disputed"].map((status) => option(status, status)).join("")}</select><button>Update</button></form></td></tr>`).join("");
  const exceptionRows = data.exceptions.slice().reverse().map((exception) => `<tr><td>${escapeHtml(exception.exception_type)}</td><td>${escapeHtml(exception.title)}</td><td>${money(exception.amount)}</td><td>${badge(exception.status)}</td><td><form method="post" action="/supervisor/exception" class="inline-form"><input type="hidden" name="exception_id" value="${exception.id}"><input name="resolution_note" placeholder="resolution note"><button>Resolve</button></form></td></tr>`).join("");
  const body = `
    <section class="grid">
      <div class="card"><h1>Supervisor Closing Desk</h1><p class="muted">Review dispatch summaries, stock movement, returns, money, expenses, problems, and exceptions.</p></div>
      <div class="card"><h2>Dispatch Closing</h2><table><thead><tr><th>Date</th><th>Coverage</th><th>Driver</th><th>Status</th><th>Loaded</th><th>Delivered</th><th>Returned</th><th>Difference</th><th>Collections</th><th>Handover</th><th>Verified Cash</th><th>Pending UPI</th><th>Pending Returns</th><th>Problems</th><th>Exceptions</th><th>Close</th></tr></thead><tbody>${assignmentRows}</tbody></table></div>
      <div class="card"><h2>Cash Handovers From Drivers</h2><p class="muted small">Driver cash handover appears here immediately after the employee submits it. Cashier verification still happens on the cashier desk.</p><table><thead><tr><th>Driver</th><th>Dispatch</th><th>Dispatch Status</th><th>Driver Submitted</th><th>Handover Status</th><th>Cashier State</th></tr></thead><tbody>${handoverRows || `<tr><td colspan="6">No handovers submitted yet.</td></tr>`}</tbody></table></div>
      <div class="card half"><h2>Expenses</h2><table><thead><tr><th>Employee</th><th>Category</th><th>Amount</th><th>Status</th><th>Action</th></tr></thead><tbody>${expenseRows}</tbody></table></div>
      <div class="card half"><h2>Problems</h2><table><thead><tr><th>Type</th><th>Title</th><th>Description</th><th>Status</th><th>Action</th></tr></thead><tbody>${problemRows}</tbody></table></div>
      <div class="card"><h2>Returns</h2><table><thead><tr><th>Driver</th><th>Retailer</th><th>Product</th><th>Qty</th><th>Reason</th><th>Status</th><th>Action</th></tr></thead><tbody>${returnRows}</tbody></table></div>
      <div class="card"><h2>Exceptions</h2><table><thead><tr><th>Type</th><th>Title</th><th>Amount</th><th>Status</th><th>Action</th></tr></thead><tbody>${exceptionRows}</tbody></table></div>
    </section>`;
  return layout(user, "/supervisor", "Supervisor", body, url);
}

function auditPage(data, user, url) {
  domain.assertRole(user, ["owner"]);
  const rows = data.audit_events.slice().reverse().slice(0, 100).map((event) => `<tr><td>${escapeHtml(event.created_at)}</td><td>${escapeHtml(event.actor_id)}</td><td>${escapeHtml(event.action)}</td><td>${escapeHtml(event.entity_type)}</td><td>${escapeHtml(event.entity_id)}</td></tr>`).join("");
  return layout(user, "/audit", "Audit", `<div class="card"><h1>Audit Events</h1><table><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>ID</th></tr></thead><tbody>${rows}</tbody></table></div>`, url);
}

async function action(req, res, data, user, fn, successPath, ignoreSaveFailure = false) {
  try {
    const body = await readBody(req);
    await fn(body);
    try {
      store.save(data);
    } catch (err) {
      if (!ignoreSaveFailure) throw err;
      console.warn("Local cache save failed, ignoring because Supabase write succeeded:", err.message);
    }
    redirect(res, `${successPath}?m=${encodeURIComponent("Saved")}`);
  } catch (error) {
    redirect(res, `${successPath}?e=${encodeURIComponent(error.message)}`);
  }
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/ui-prototype/styles.css") {
    return sendAsset(res, "text/css; charset=utf-8", path.join(PROTOTYPE_DIR, "styles.css"), { "Cache-Control": "no-store" });
  }
  if (url.pathname === "/ui-prototype/app.js") {
    return sendAsset(res, "application/javascript; charset=utf-8", path.join(PROTOTYPE_DIR, "app.js"), { "Cache-Control": "no-store" });
  }
  if (url.pathname === "/employee-bridge.js") {
    return sendAsset(res, "application/javascript; charset=utf-8", path.join(__dirname, "..", "public", "employee-bridge.js"), { "Cache-Control": "no-store" });
  }
  if (url.pathname === "/supervisor-bridge.js") {
    return sendAsset(res, "application/javascript; charset=utf-8", path.join(__dirname, "..", "public", "supervisor-bridge.js"), { "Cache-Control": "no-store" });
  }
  if (url.pathname === "/cashier-bridge.js") {
    return sendAsset(res, "application/javascript; charset=utf-8", path.join(__dirname, "..", "public", "cashier-bridge.js"), { "Cache-Control": "no-store" });
  }
  if (url.pathname === "/owner-bridge.js") {
    return sendAsset(res, "application/javascript; charset=utf-8", path.join(__dirname, "..", "public", "owner-bridge.js"), { "Cache-Control": "no-store" });
  }
  if (url.pathname === "/login-bridge.js") {
    return sendAsset(res, "application/javascript; charset=utf-8", path.join(__dirname, "..", "public", "login-bridge.js"), { "Cache-Control": "no-store" });
  }
  if (url.pathname === "/shop-drawer.js") {
    return sendAsset(res, "application/javascript; charset=utf-8", path.join(__dirname, "..", "public", "shop-drawer.js"), { "Cache-Control": "no-store" });
  }
  if (url.pathname === "/styles.css") {
    return sendAsset(res, "text/css; charset=utf-8", path.join(__dirname, "..", "public", "styles.css"));
  }

  let expectedRole = null;
  if (url.pathname.startsWith("/api/employee/") || url.pathname === "/employee" || url.pathname === "/employee-bridge.js") {
    expectedRole = "driver";
  } else if (url.pathname.startsWith("/api/supervisor/") || url.pathname === "/supervisor" || url.pathname === "/supervisor-bridge.js") {
    expectedRole = "supervisor";
  } else if (url.pathname.startsWith("/api/cashier/") || url.pathname === "/cashier" || url.pathname === "/cashier-bridge.js") {
    expectedRole = "cashier";
  } else if (url.pathname.startsWith("/api/owner/") || url.pathname === "/dashboard" || url.pathname === "/setup" || url.pathname === "/assignments" || url.pathname === "/owner-bridge.js") {
    expectedRole = "owner";
  }

  const data = store.load();
  const user = await getCurrentUser(req, data);

  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/login")) {
    if (user && url.pathname === "/") return redirect(res, homeFor(user));
    return send(res, 200, loginPage(url));
  }

  if (req.method === "GET" && url.pathname === "/employee") {
    if (!user) return redirect(res, "/login");
    if (!canAccessRole(user, "driver")) return send(res, 403, "Forbidden");
    if (user) {
      const employeeObj = data.employees.find((e) => e.id === user.employee_id);
      const roleType = employeeObj ? employeeObj.role_type : "driver";
      return send(res, 200, prototypePage(roleType, "/employee-bridge.js?v=3", csrfTokenFor(req)), { "Cache-Control": "no-store" });
    }
  }

  if (req.method === "GET" && url.pathname === "/cashier") {
    if (!user) return redirect(res, "/login");
    if (!canAccessRole(user, "cashier")) return send(res, 403, "Forbidden");
    return send(res, 200, prototypePage("cashier", "/cashier-bridge.js", csrfTokenFor(req)), { "Cache-Control": "no-store" });
  }

  if (req.method === "GET" && url.pathname === "/supervisor") {
    if (!user) return redirect(res, "/login");
    if (!canAccessRole(user, "supervisor")) return send(res, 403, "Forbidden");
    return send(res, 200, prototypePage("supervisor", "/supervisor-bridge.js?v=2", csrfTokenFor(req)), { "Cache-Control": "no-store" });
  }

  if (req.method === "GET" && url.pathname === "/dashboard") {
    if (!user) return redirect(res, "/login");
    if (!canAccessRole(user, "owner")) return send(res, 403, "Forbidden");
    return send(res, 200, prototypePage("owner", "/owner-bridge.js", csrfTokenFor(req)), { "Cache-Control": "no-store" });
  }

  if (req.method === "POST" && url.pathname === "/login") {
    const body = await readBody(req);
    let found = null;
    let sessionCookies = [];
    let authError = "";
    const csrfToken = crypto.randomBytes(32).toString("hex");
    try {
      const supabaseSession = await signInWithSupabase(body.login, body.password);
      if (supabaseSession?.access_token) {
        await ensureOwnerBootstrapFromSession(supabaseSession.access_token);
        sessionCookies = [
          cookie("sb_access_token", supabaseSession.access_token),
          cookie("sb_refresh_token", supabaseSession.refresh_token || ""),
          cookie("csrf_token", csrfToken)
        ];
        const authReq = { headers: { cookie: `sb_access_token=${encodeURIComponent(supabaseSession.access_token)}; csrf_token=${csrfToken}` } };
        found = await getCurrentUser(authReq, data);
      }
    } catch (error) {
      authError = error.message;
      found = null;
    }
    if (!found && DEMO_MODE) {
      found = domain.authenticate(data, body.login, body.password);
      if (found) {
        const sid = crypto.randomBytes(24).toString("hex");
        sessions.set(sid, { userId: found.id, csrfToken });
        sessionCookies = [
          cookie("sid", sid),
          cookie("csrf_token", csrfToken)
        ];
      }
    }
    if (!found) return redirect(res, `/login?e=${encodeURIComponent(authError || "Invalid login or password")}`);
    return redirect(res, homeFor(found), {
      "Set-Cookie": sessionCookies
    });
  }

  if (req.method === "POST" && url.pathname === "/owner/register") {
    if (!validatePublicMutationOrigin(req, res)) return;
    try {
      const body = await readBody(req);
      const ownerSession = SUPABASE_SERVICE_ROLE_KEY
        ? await createOwnerAccountWithAdmin(data, body)
        : await signUpOwnerWithSupabase(body);
      const accessToken = ownerSession?.access_token;
      if (!accessToken) {
        return redirect(res, "/login?m=Check%20your%20email%20to%20finish%20creating%20the%20owner%20account");
      }
      if (!SUPABASE_SERVICE_ROLE_KEY) await bootstrapOwnerAccount(accessToken, body);
      const csrfToken = crypto.randomBytes(32).toString("hex");
      store.save(data);
      return redirect(res, "/dashboard", {
        "Set-Cookie": [
          cookie("sb_access_token", accessToken),
          cookie("sb_refresh_token", ownerSession.refresh_token || ""),
          cookie("csrf_token", csrfToken)
        ]
      });
    } catch (error) {
      return redirect(res, `/login?e=${encodeURIComponent(error.message)}`);
    }
  }

  if (!user) {
    if (url.pathname.startsWith("/api/")) return sendJson(res, 401, { ok: false, error: "Authentication required." });
    return redirect(res, "/login");
  }

  if (expectedRole && !canAccessRole(user, expectedRole)) {
    if (url.pathname.startsWith("/api/")) return sendJson(res, 403, { ok: false, error: "Forbidden." });
    return send(res, 403, "Forbidden");
  }

  if (!(await validateCsrf(req, res, url))) return;

  if (req.method === "POST" && url.pathname === "/logout") {
    const cookies = parseCookies(req.headers.cookie || "");
    const sid = cookies.sid;
    if (sid) sessions.delete(sid);
    return redirect(res, "/login", {
      "Set-Cookie": [
        clearCookie("sid"),
        clearCookie("csrf_token"),
        clearCookie("sb_access_token"),
        clearCookie("sb_refresh_token"),
        clearCookie("sid_driver"),
        clearCookie("sid_supervisor"),
        clearCookie("sid_cashier"),
        clearCookie("sid_owner")
      ]
    });
  }

  if (url.pathname === "/api/employee/context" && req.method === "GET") {
    try {
      return sendJson(res, 200, { ok: true, context: employeeApiContext(data, user) });
    } catch (error) {
      return sendJson(res, 403, { ok: false, error: error.message });
    }
  }

  if (url.pathname.startsWith("/api/employee/") && req.method === "POST") {
    const body = await readApiBody(req);
    if (url.pathname === "/api/employee/attendance") {
      return apiAction(req, res, data, user, () => {
        const existing = attendanceForToday(data, user);
        return existing || domain.markAttendance(data, user);
      });
    }
    if (url.pathname === "/api/employee/load-confirm-start") {
      return apiAction(req, res, data, user, () => recordPrototypeLoadConfirmStart(data, user, body));
    }
    if (url.pathname === "/api/employee/shop-stop") {
      return apiAction(req, res, data, user, () => recordPrototypeShopStop(data, user, body));
    }
    if (url.pathname === "/api/employee/expense") {
      return apiAction(req, res, data, user, () => {
        const assignment = currentEmployeeAssignment(data, user);
        return domain.recordExpense(data, user, {
          assignment_id: assignment.id,
          category: body.category,
          amount: body.amount
        });
      });
    }
    if (url.pathname === "/api/employee/handover") {
      return apiAction(req, res, data, user, () => {
        const assignment = currentEmployeeAssignment(data, user);
        const handover = domain.submitCashHandover(data, user, {
          assignment_id: assignment.id,
          reported_amount: body.reported_amount
        });
        const active = (data.route_sessions || []).some((session) => session.assignment_id === assignment.id && session.status === "active");
        if (active) domain.endRoute(data, user, assignment.id);
        return handover;
      });
    }
    return sendJson(res, 404, { ok: false, error: "Unknown employee API route." });
  }

  if (url.pathname === "/api/cashier/context" && req.method === "GET") {
    try {
      return sendJson(res, 200, { ok: true, context: cashierApiContext(data, user) });
    } catch (error) {
      return sendJson(res, 403, { ok: false, error: error.message });
    }
  }

  if (url.pathname === "/api/cashier/verify" && req.method === "POST") {
    const body = await readApiBody(req);
    return apiAction(req, res, data, user, () => domain.verifyCashHandover(data, user, body), cashierApiContext);
  }

  if (url.pathname === "/api/supervisor/context" && req.method === "GET") {
    try {
      return sendJson(res, 200, { ok: true, context: supervisorApiContext(data, user) });
    } catch (error) {
      return sendJson(res, 403, { ok: false, error: error.message });
    }
  }

  if (url.pathname.startsWith("/api/supervisor/") && req.method === "POST") {
    const body = await readApiBody(req);
    if (url.pathname === "/api/supervisor/dispatch") {
      return apiAction(req, res, data, user, () => createPrototypeDispatch(data, user, body), supervisorApiContext);
    }
    if (url.pathname === "/api/supervisor/expense") {
      return apiAction(req, res, data, user, () => domain.reviewExpense(data, user, {
        expense_id: body.expense_id || body.id,
        status: body.status || "approved"
      }), supervisorApiContext);
    }
    if (url.pathname === "/api/supervisor/problem") {
      return apiAction(req, res, data, user, () => domain.updateProblem(data, user, {
        problem_id: body.problem_id || body.id,
        status: body.status || "resolved"
      }), supervisorApiContext);
    }
    if (url.pathname === "/api/supervisor/return") {
      return apiAction(req, res, data, user, () => domain.updateReturn(data, user, {
        return_id: body.return_id || body.id,
        status: body.status || "received_by_office",
        notes: body.notes
      }), supervisorApiContext);
    }
    if (url.pathname === "/api/supervisor/exception") {
      return apiAction(req, res, data, user, () => domain.resolveException(data, user, {
        exception_id: body.exception_id || body.id,
        resolution_note: body.notes || body.resolution_note || "Resolved"
      }), supervisorApiContext);
    }
    if (url.pathname === "/api/supervisor/close") {
      return apiAction(req, res, data, user, () => domain.closeRoute(data, user, {
        assignment_id: body.assignment_id || body.id,
        close_type: body.close_type,
        notes: body.notes
      }), supervisorApiContext);
    }
    if (url.pathname === "/api/supervisor/inward") {
      const records = JSON.parse(body.records || "[]");
      const invoice = body.invoice || "N/A";
      const notes = body.notes || "";
      return apiAction(req, res, data, user, () => {
        const results = [];
        for (const record of records) {
          const product = data.products.find(p => p.name === record.name);
          if (!product) throw new Error(`Product ${record.name} not found`);
          results.push(domain.recordStockInward(data, user, {
            product_id: product.id,
            product_description: product.name,
            quantity: record.qty,
            unit: product.unit || "case",
            source_ref: invoice,
            storage_zone: record.zone || product.zone || "shaded",
            damaged_quantity: record.dmg || 0,
            notes: notes
          }));
        }
        return results;
      }, supervisorApiContext);
    }
    return sendJson(res, 404, { ok: false, error: "Unknown supervisor API route." });
  }

  if (url.pathname === "/api/owner/context" && req.method === "GET") {
    try {
      return sendJson(res, 200, { ok: true, context: await ownerApiContext(data, user, req) });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }

  if (url.pathname.startsWith("/api/owner/setup/") && req.method === "POST") {
    const body = await readApiBody(req);
    if (url.pathname === "/api/owner/setup/employees") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return apiAction(req, res, data, user, async () => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseEntity("/rest/v1/employees", {
            organization_id: user.organization_id,
            name: String(body.name || "").trim(),
            phone: String(body.phone || "").trim(),
            role_type: body.role_type || body.role || "salesperson",
            status: "active"
          }, ownerAccessToken);
          data.employees = data.employees || [];
          data.employees.push(entity);
          return entity;
        }
        return domain.createEmployee(data, user, {
          name: body.name,
          phone: body.phone,
          role_type: body.role_type || body.role
        });
      }, ownerApiContext, SUPABASE_AUTH_ENABLED);
    }
    if (url.pathname === "/api/owner/setup/routes") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return apiAction(req, res, data, user, async () => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseEntity("/rest/v1/routes", {
            organization_id: user.organization_id,
            name: String(body.name || "").trim(),
            area: String(body.area || "").trim(),
            active: true
          }, ownerAccessToken);
          data.routes = data.routes || [];
          data.routes.push(entity);
          return entity;
        }
        return domain.createRoute(data, user, body);
      }, ownerApiContext, SUPABASE_AUTH_ENABLED);
    }
    if (url.pathname === "/api/owner/setup/vehicles") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return apiAction(req, res, data, user, async () => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseEntity("/rest/v1/vehicles", {
            organization_id: user.organization_id,
            name: String(body.name || "").trim(),
            registration_number: String(body.registration_number || body.reg || "").trim(),
            vehicle_type: body.vehicle_type || body.type || "auto",
            active: true
          }, ownerAccessToken);
          data.vehicles = data.vehicles || [];
          data.vehicles.push(entity);
          return entity;
        }
        return domain.createVehicle(data, user, {
          name: body.name,
          registration_number: body.registration_number || body.reg,
          vehicle_type: body.vehicle_type || body.type
        });
      }, ownerApiContext, SUPABASE_AUTH_ENABLED);
    }
    if (url.pathname === "/api/owner/setup/products") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return apiAction(req, res, data, user, async () => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseEntity("/rest/v1/products", {
            organization_id: user.organization_id,
            name: String(body.name || "").trim(),
            default_unit: String(body.default_unit || body.unit || "").trim(),
            default_price: Number(body.default_price || body.price || 0),
            active: true
          }, ownerAccessToken);
          data.products = data.products || [];
          data.products.push(entity);
          return entity;
        }
        return domain.createProduct(data, user, {
          name: body.name,
          default_unit: body.default_unit || body.unit,
          default_price: body.default_price || body.price
        });
      }, ownerApiContext, SUPABASE_AUTH_ENABLED);
    }
    if (url.pathname === "/api/owner/setup/retailers") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return apiAction(req, res, data, user, async () => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseEntity("/rest/v1/retailers", {
            organization_id: user.organization_id,
            name: String(body.name || "").trim(),
            address: String(body.address || "").trim(),
            route_id: body.route_id || null,
            active: true
          }, ownerAccessToken);
          data.retailers = data.retailers || [];
          data.retailers.push(entity);
          return entity;
        }
        return domain.createRetailer(data, user, body);
      }, ownerApiContext, SUPABASE_AUTH_ENABLED);
    }
    if (url.pathname === "/api/owner/setup/users") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return apiAction(req, res, data, user, async () => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseStaffAccount(data, user, body, ownerAccessToken);
          // createSupabaseStaffAccount internally pushes to data.users via domain.createUser
          return entity;
        }
        return domain.createUser(data, user, body);
      }, ownerApiContext, SUPABASE_AUTH_ENABLED);
    }
    return sendJson(res, 404, { ok: false, error: "Unknown owner setup API route." });
  }



  if (req.method === "GET") {
    try {
      if (url.pathname === "/dashboard") return send(res, 200, withCsrf(dashboardPage(data, user, url), csrfTokenFor(req)));
      if (url.pathname === "/setup") return send(res, 200, withCsrf(setupPage(data, user, url), csrfTokenFor(req)));
      if (url.pathname === "/assignments") return send(res, 200, withCsrf(assignmentsPage(data, user, url), csrfTokenFor(req)));
      if (url.pathname === "/employee") return send(res, 200, withCsrf(employeePage(data, user, url), csrfTokenFor(req)), { "Cache-Control": "no-store" });
      if (url.pathname === "/cashier") return send(res, 200, withCsrf(cashierPage(data, user, url), csrfTokenFor(req)));
      if (url.pathname === "/supervisor") return send(res, 200, withCsrf(supervisorPage(data, user, url), csrfTokenFor(req)));
      if (url.pathname === "/audit") return send(res, 200, withCsrf(auditPage(data, user, url), csrfTokenFor(req)));
    } catch (error) {
      return send(res, 403, layout(user, url.pathname, "Error", `<div class="notice error">${escapeHtml(error.message)}</div>`, url));
    }
  }

  if (req.method === "POST") {
    const setupRedirect = `/setup?tab=${url.searchParams.get("tab") || "profile"}`;
    if (url.pathname === "/setup/profile") return action(req, res, data, user, (body) => domain.updateOrganizationProfile(data, user, body), setupRedirect);
    if (url.pathname === "/setup/products") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return action(req, res, data, user, async (body) => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseEntity("/rest/v1/products", {
            organization_id: user.organization_id,
            name: String(body.name || "").trim(),
            default_unit: String(body.default_unit || body.unit || "").trim(),
            default_price: Number(body.default_price || body.price || 0),
            active: true
          }, ownerAccessToken);
          data.products = data.products || [];
          data.products.push(entity);
          return entity;
        }
        return domain.createProduct(data, user, body);
      }, setupRedirect, SUPABASE_AUTH_ENABLED);
    }
    if (url.pathname === "/setup/employees") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return action(req, res, data, user, async (body) => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseEntity("/rest/v1/employees", {
            organization_id: user.organization_id,
            name: String(body.name || "").trim(),
            phone: String(body.phone || "").trim(),
            role_type: body.role_type || body.role || "salesperson",
            status: "active"
          }, ownerAccessToken);
          data.employees = data.employees || [];
          data.employees.push(entity);
          return entity;
        }
        return domain.createEmployee(data, user, body);
      }, setupRedirect, SUPABASE_AUTH_ENABLED);
    }
    if (url.pathname === "/setup/routes") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return action(req, res, data, user, async (body) => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseEntity("/rest/v1/routes", {
            organization_id: user.organization_id,
            name: String(body.name || "").trim(),
            area: String(body.area || "").trim(),
            active: true
          }, ownerAccessToken);
          data.routes = data.routes || [];
          data.routes.push(entity);
          return entity;
        }
        return domain.createRoute(data, user, body);
      }, setupRedirect, SUPABASE_AUTH_ENABLED);
    }
    if (url.pathname === "/setup/vehicles") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return action(req, res, data, user, async (body) => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseEntity("/rest/v1/vehicles", {
            organization_id: user.organization_id,
            name: String(body.name || "").trim(),
            registration_number: String(body.registration_number || body.reg || "").trim(),
            vehicle_type: body.vehicle_type || body.type || "auto",
            active: true
          }, ownerAccessToken);
          data.vehicles = data.vehicles || [];
          data.vehicles.push(entity);
          return entity;
        }
        return domain.createVehicle(data, user, body);
      }, setupRedirect, SUPABASE_AUTH_ENABLED);
    }
    if (url.pathname === "/setup/retailers") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return action(req, res, data, user, async (body) => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseEntity("/rest/v1/retailers", {
            organization_id: user.organization_id,
            name: String(body.name || "").trim(),
            address: String(body.address || "").trim(),
            route_id: body.route_id || null,
            active: true
          }, ownerAccessToken);
          data.retailers = data.retailers || [];
          data.retailers.push(entity);
          return entity;
        }
        return domain.createRetailer(data, user, body);
      }, setupRedirect, SUPABASE_AUTH_ENABLED);
    }
    if (url.pathname === "/setup/users") {
      const ownerAccessToken = parseCookies(req.headers.cookie || "").sb_access_token || "";
      return action(req, res, data, user, async (body) => {
        if (SUPABASE_AUTH_ENABLED) {
          const entity = await createSupabaseStaffAccount(data, user, body, ownerAccessToken);
          return entity;
        }
        return domain.createUser(data, user, body);
      }, setupRedirect, SUPABASE_AUTH_ENABLED);
    }
    if (url.pathname === "/assignments") return action(req, res, data, user, (body) => domain.createAssignment(data, user, body), "/assignments");
    if (url.pathname === "/stock/inward") return action(req, res, data, user, (body) => domain.recordStockInward(data, user, body), "/assignments");
    if (url.pathname === "/employee/attendance") return action(req, res, data, user, () => domain.markAttendance(data, user), "/employee");
    if (url.pathname === "/employee/loading") return action(req, res, data, user, (body) => domain.recordDispatchLoading(data, user, body), "/employee");
    if (url.pathname === "/employee/confirm-packages") return action(req, res, data, user, (body) => domain.confirmPackagesTaken(data, user, body.assignment_id), "/employee");
    if (url.pathname === "/employee/start") return action(req, res, data, user, (body) => domain.startRoute(data, user, body.assignment_id), "/employee");
    if (url.pathname === "/employee/confirm-start") return action(req, res, data, user, (body) => {
      const assignment = domain.byId(data, "daily_assignments", body.assignment_id);
      if (!assignment) throw new Error("Assignment not found.");
      if (!assignment.packages_confirmed_at) domain.confirmPackagesTaken(data, user, assignment.id);
      if (assignment.status === "planned") domain.startRoute(data, user, assignment.id);
      return assignment;
    }, "/employee");
    if (url.pathname === "/employee/end") return action(req, res, data, user, (body) => domain.endRoute(data, user, body.assignment_id), "/employee");
    if (url.pathname === "/employee/delivery") return action(req, res, data, user, (body) => domain.recordDeliveryStop(data, user, body), "/employee");
    if (url.pathname === "/employee/collection") return action(req, res, data, user, (body) => domain.recordCollection(data, user, body), "/employee");
    if (url.pathname === "/employee/return") return action(req, res, data, user, (body) => domain.recordReturn(data, user, body), "/employee");
    if (url.pathname === "/employee/expense") return action(req, res, data, user, (body) => domain.recordExpense(data, user, body), "/employee");
    if (url.pathname === "/employee/problem") return action(req, res, data, user, (body) => domain.reportProblem(data, user, body), "/employee");
    if (url.pathname === "/employee/handover") return action(req, res, data, user, (body) => domain.submitCashHandover(data, user, body), "/employee");
    if (url.pathname === "/employee/handover-end") return action(req, res, data, user, (body) => {
      const assignment = domain.byId(data, "daily_assignments", body.assignment_id);
      if (!assignment) throw new Error("Assignment not found.");
      const handover = domain.submitCashHandover(data, user, {
        assignment_id: assignment.id,
        reported_amount: body.reported_amount
      });
      const active = (data.route_sessions || []).some((session) => session.assignment_id === assignment.id && session.status === "active");
      if (active) domain.endRoute(data, user, assignment.id);
      return handover;
    }, "/employee");
    if (url.pathname === "/cashier/verify") return action(req, res, data, user, (body) => domain.verifyCashHandover(data, user, body), "/cashier");
    if (url.pathname === "/supervisor/expense") return action(req, res, data, user, (body) => domain.reviewExpense(data, user, body), "/supervisor");
    if (url.pathname === "/supervisor/problem") return action(req, res, data, user, (body) => domain.updateProblem(data, user, body), "/supervisor");
    if (url.pathname === "/supervisor/return") return action(req, res, data, user, (body) => domain.updateReturn(data, user, body), "/supervisor");
    if (url.pathname === "/supervisor/exception") return action(req, res, data, user, (body) => domain.resolveException(data, user, body), "/supervisor");
    if (url.pathname === "/supervisor/close") return action(req, res, data, user, (body) => domain.closeRoute(data, user, body), "/supervisor");
  }

  send(res, 404, layout(user, url.pathname, "Not Found", `<div class="card"><h1>Not found</h1></div>`, url));
}

store.ensureStore();
const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(error.stack || error.message);
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Distributor Control V1 running at http://localhost:${PORT}`);
  });
}

module.exports = Object.assign(handle, { server, handle });
