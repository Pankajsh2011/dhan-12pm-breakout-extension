# Mobile App + Subscription — Detailed Plan & Legal Checklist

Decision question: Can this Chrome Extension become an Android/iOS app and earn
by selling subscriptions? Verdict first, evidence and steps below.

## 0. Bottom line

- Technically: YES. The heavy work (live scanning, pattern detection) already
  runs on the cloud server (`cloud-server/server.js`). A mobile app is mostly
  a thin client over `/api/state` + push notifications. Core detectors
  (`patterns.js`, `detector.js`) are pure JavaScript and reusable as-is.
- Commercially: POSSIBLE, NOT GUARANTEED. Revenue depends on users, trust,
  and retention — not on the code alone.
- Legally: THIS IS THE GATING ITEM. Selling buy/sell signals with entry,
  stoploss and targets for a fee sits squarely inside SEBI's Research
  Analyst definition. Do not launch paid subscriptions before resolving the
  legal checklist in section 2.

## 1. Product options (pick one, in this order)

### Phase 0 — Validate (1–2 weeks, current setup)
- Keep Chrome extension as-is. Use it yourself daily.
- Note genuine + false signals in a sheet. Fix F&O parser leftovers.
- Goal: know the hit-rate honestly before charging anyone.

### Phase 1 — Android APK for testing (Capacitor wrap)
- Wrap the existing dashboard web UI with Capacitor into an Android app.
- App polls the cloud `/api/state` (with the user's desk passcode) every few
  seconds while open; server does all market scanning.
- Sideload APK on your own phone / 2–3 testers. No store, no fees.
- Effort: ~1 weekend. Cost: ₹0.

### Phase 2 — Push notifications + per-user accounts (needed for scale)
- Add FCM (Android) / APNs (iOS) push in the cloud server: when a new alert
  is created server-side, push it to all subscribed devices.
- Replace the single shared desk passcode with per-user license keys:
  each user = own passcode/token vault (encrypted at rest), own device list.
- Server stops using ONE pushed token for everyone (see legal section 2.4).

### Phase 3 — Play Store release + subscriptions
- Google Play developer account: $25 one-time.
- Complete Google's Financial Features Declaration; India stock/investment
  apps must comply with SEBI-administered laws.
- Subscriptions via Razorpay (web/Android). Free tier (delayed/limited
  patterns), Pro tier (full live radar, F&O, commodity, exit alerts).
  Indicative pricing to test: ₹499–₹999/month — market decides, not us.

### Phase 4 — iOS
- Apple Developer Program: $99/year.
- Same Capacitor codebase; add APNs push.
- iOS subscriptions MUST use Apple In-App Purchase (Guideline 3.1.1/3.1.2):
  Razorpay/license-key unlock is not allowed on iOS. Apple takes
  30% (15% under Small Business Program).
- Guideline 3.2.1(viii): trading/finance apps need the licences for the
  regions served, and copy must not promise guaranteed returns.

## 2. Legal checklist (resolve BEFORE charging money)

### 2.1 SEBI Research Analyst (RA) registration — biggest risk
SEBI RA Regulations 2014 define a "research analyst" as a person who, **for
consideration**, provides research services. Research services explicitly
include buy/sell/hold recommendations, price targets, **stop-loss targets**,
trading calls and model portfolios on listed securities.

Our app literally emits: BUY/SELL bias + Entry + SL + Target 1/2 + RR, to
subscribers, for a fee. That is the textbook case SEBI has acted against
(paid Telegram channels etc. were fined and refunds ordered for unregistered
advisory). The medium (app vs Telegram) does not matter.

Routes:
- **A) Register as RA**: graduate degree (any discipline, recent amendment)
  + NISM-Series-XV Research Analyst certification, SEBI registration,
  renewal every 5 years, prescribed disclosures, grievance/record-keeping
  compliance. Get a CA/CS to confirm current fees and process.
- **B) Stay purely educational**: no specific buy/sell calls on specific
  securities, only general teaching of chart patterns. Hard to square with
  a live signal product — the moment entry/SL/target is shown for a
  specific stock/index option, it looks like a trading call.
- **C) Free tool, monetise differently** (e.g., sell the software licence as
  a neutral scanner where the USER's own token/algo generates signals on
  their machine). Still needs a lawyer's written opinion; labelling alone
  ("not advice") does not protect an unregistered paid-tips business.

Do NOT rely on disclaimers alone. SEBI has repeatedly said education-washing
does not exempt unregistered advisory.

### 2.2 Claims & marketing rules
- No "guaranteed returns", no profit screenshots as promises, no
  risk-free language — anywhere (app, ads, social posts).
- Every screen: "Market risk hai. Ye financial advice nahi hai."
- Keep records of alerts sent (timestamps, levels) — useful both for
  compliance and for honest performance disclosure.

### 2.3 Google Play (India)
- Financial Features Declaration in Play Console is mandatory.
- India stock-trading/investment apps must comply with SEBI-administered
  laws (SEBI Act, SCRA). Google now labels *verified* (SEBI-registered)
  investment apps in India; unregistered apps may be flagged/restricted.

### 2.4 Dhan API + exchange data licence
- Dhan Data API is a paid subscription (about ₹499/month per account).
- Dhan's API Terms restrict publishing/redistributing platform material
  and require adherence to data-usage policies; there is an API Partner
  declaration route for organisations.
- Current design (ONE token pushed by one PC, signals served to many PCs)
  is fine for personal use. Commercially it becomes redistribution of
  market data obtained under one user's API subscription to others —
  get Dhan's written clarification, or restructure: every paying user
  connects their OWN Dhan Data API token, isolated per user on the server.
- Displaying live NSE/MCX prices commercially can also require exchange
  data licences/vendor fees. Confirm before scaling.

### 2.5 Business basics
- GST registration for subscription income; Razorpay merchant KYC.
- Privacy policy + terms of service in app (mandatory for stores).
- Refund policy (stores and consumer law expect one).

## 3. Technical architecture (target)

```
Mobile App (Capacitor, shared UI)          Chrome Extension (existing)
        |  poll /api/state + push                |  poll /api/state
        v                                        v
┌─────────────────────────────────────────────────────────┐
│ Cloud Server (Node)                                     │
│  per-user: license key, own Dhan/mStock token (vault)   │
│  scan loop -> detectors -> alerts -> FCM/APNs push      │
└─────────────────────────────────────────────────────────┘
        |
   Dhan / mStock APIs (user's own token each)
```

- Keep `patterns.js` / `detector.js` / `fnoRadar.js` as the shared brain.
- Server upgrades before multi-user: user auth (license key), token vault
  encryption, per-user scan isolation, rate-limit handling (Dhan option
  chain = 1 req/3s per token), push fan-out, paid hosting (free Render
  spins down and loses ephemeral files — use a small VPS or paid instance).
- Mobile shell first choice: Capacitor (fastest reuse). React Native only
  if native background/push behaviour becomes a problem.

## 4. Costs (indicative, verify before paying)

| Item | Cost |
|---|---|
| Google Play developer | $25 one-time |
| Apple Developer Program | $99/year |
| Hosting (paid small instance/VPS) | ~₹500–2,000/month |
| Firebase Cloud Messaging | Free tier likely enough early |
| Razorpay | ~2% per transaction |
| SEBI RA registration/certification | Get exact current fees from SEBI/NISM/CA |

## 5. Go / No-Go checklist

- [ ] 2 weeks personal use log reviewed honestly (hit-rate, false alerts)
- [ ] Written opinion: RA registration needed ya nahi (CA/CS/lawyer)
- [ ] Dhan written clarification on commercial multi-user model
- [ ] Android APK internal test on a real phone
- [ ] Push notifications working from cloud server
- [ ] Per-user license + token isolation implemented
- [ ] Disclaimers everywhere; zero "guaranteed profit" language
- [ ] Play Console Financial Features Declaration ready

## 6. Honest earning framing

Subscription income is possible only after legal setup + real users.
Anyone promising fixed earnings before validation is misleading you.
The realistic sequence: validate signal quality -> Android testers ->
legal route decided -> store launch -> iterate on conversions/retention.

Sources checked Dec 2026: SEBI RA Regulations 2014 & FAQs, SEBI IA
Regulations 2013, DhanHQ Terms & API partner declarations, Google Play
Financial Services policy, Apple App Review Guidelines 3.1/3.2.1.
This document is a planning aid, not legal advice.
