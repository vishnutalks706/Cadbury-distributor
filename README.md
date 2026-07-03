# Distributor Control System V1

This is a dependency-free Node web app for the V1 daily operations loop.

It is not a Cadbury DMS replacement. It is the distributor's operational control layer for people, routes, money, expenses, problems, exceptions, and daily route closing.

## Run

```bash
npm start
```

Open:

```text
http://localhost:3000
```

## Demo Logins

All demo users use password:

```text
demo123
```

| Role | Login |
|---|---|
| Owner/Admin | owner@demo.local |
| Supervisor | supervisor@demo.local |
| Cashier | cashier@demo.local |
| Employee | employee@demo.local |

## Tests

```bash
npm test
```

## Reset Demo Data

```bash
npm run reset
```

The app stores data in:

```text
data/store.json
```

## V1 Coverage

- Login and role-based navigation.
- Business setup for company context, local operating language/jargon, employees, routes, vehicles, users, and product catalog.
- Product catalog defaults for SKU/code, aliases, pack size, unit, storage zone, and default value.
- Daily auto dispatch assignments with coverage notes and optional helper.
- Lightweight stock inward recording from Cadbury/company.
- Dispatch loading/outward stock recording.
- Product selection in stock inward, loading, delivery, and returns, with manual product fallback.
- Driver package confirmation before dispatch start.
- Employee attendance, dispatch start/end, shop deliveries, collections, returns, expenses, problems, and cash handover.
- Cashier cash verification.
- Automatic cash mismatch exceptions.
- Supervisor expense approval, return status updates, problem resolution, exception resolution, and dispatch closing.
- Stock reconciliation: loaded minus delivered minus returned.
- Automatic stock difference exception when dispatch closes with exception and stock does not reconcile.
- Owner dashboard with reported, verified, pending, mismatch, and stock movement labels.
- Audit events for critical actions.
