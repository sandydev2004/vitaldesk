# VITALDESK Hospital Management System — Complete Project Audit Report

**Audit Date:** 2026-12-14  
**Workspace Root:** `c:\Users\SR SANDEEP KUMAR\Desktop\PROJECT - Copy`  
**Firebase Project ID:** `vitaldesk-88ef4`  
**Audit Scope:** Full-stack source code inspection, Firebase architecture & rules review, 20-module verification, backend API & security audit, UI/UX & responsiveness inspection, and safe live Firebase + Express connectivity testing. No project source files were altered and no existing patient/hospital records were modified or deleted during this audit. All credentials and secret values are omitted.

---

## PHASE 1: PROJECT STRUCTURE

### 1.1 Architecture Overview
- **Architecture Pattern:** Monolithic Node.js + Express (`express` v5.3.0) backend serving static frontend HTML/CSS/JS pages from the workspace root and exposing REST APIs under `/api/*` backed by Firebase Admin SDK (`firebase-admin` v14.6.0).
- **Databases:**
  - **Firebase Realtime Database (RTDB):** Operational hospital records (`appointments`, `orders`, `lab_bookings`, `ambulance_requests`, `uploaded_prescriptions`, `contact_messages`).
  - **Cloud Firestore:** User role/account metadata (`users`), authentication & session audit history (`auth_logs`), and one-time bootstrap lock (`system_config/bootstrap`).
  - **Firebase Authentication:** Identity provider (`Email/Password`).

### 1.2 Frontend Pages (18 HTML Files)
| File | Role / Purpose | Access Scope |
|---|---|---|
| `index.html` | Entry redirect (`meta refresh` + JS `location.replace`) to `login.html` | Public |
| `login.html` | Patient / Doctor / Super Admin sign-in + password reset | Public |
| `register.html` | Self-registration (`patient` role enforced server-side) | Public |
| `h home page.html` | Authenticated patient home portal, nav, search, AI chat widget | Authenticated |
| `dashboard.html` | Role-aware hospital digital dashboard (metrics + nav sidebar) | Authenticated |
| `admin.html` | Super Admin control console (RTDB CRUD, User Mgmt, Auth Logs, CSV) | Super Admin only |
| `doctor.html` | Doctor Clinical Workspace (assigned appointments, labs, prescriptions) | Doctor only |
| `book.html` | Static doctor showcase cards linking to `book1.html` | Authenticated |
| `doctorsc.html` | Interactive doctor schedule selector + booking redirect | Authenticated |
| `book1.html` | Appointment booking form -> `sessionStorage` -> `payment.html` | Authenticated |
| `medician.html` | Pharmacy catalog with search filter -> `medician1.html` | Authenticated |
| `medician1.html` | Medicine order form (qty, address) -> `sessionStorage` -> `payment.html` | Authenticated |
| `lab.html` | Diagnostic lab booking cards (₹1200) -> `sessionStorage` -> `payment.html` | Authenticated |
| `payment.html` | Simulated payment checkout -> `POST /api/patient/payment` | Authenticated |
| `appointment-success.html` | Static booking confirmation screen | Authenticated |
| `APP.HTML` | Patient appointment history (`GET /api/patient/appointments`) | Authenticated |
| `oderhistry.html` | Patient medicine order history (`GET /api/patient/orders`) | Authenticated |
| `prep.html` | Prescription upload metadata form (`POST /api/patient/prescriptions`) | Authenticated |
| `abmbulce.html` | Emergency ambulance request (`POST /api/public/ambulance`) | Public |
| `cont.html` | Public contact form (`POST /api/public/contact`) | Public |
| `viedo.html` | Jitsi Meet embedded video consultation (`meet.jit.si`) | Authenticated |

*(Count: 21 `.html`/`.HTML` files total including `index.html`, `APP.HTML`, `appointment-success.html`, `h home page.html`.)*

### 1.3 Backend Files
- `server.js` — Express server entry point, security headers (`helmet`), CORS, rate limiting, API routing, static file serving, and HTTP secret-file blocking.
- `backend/firebaseAdmin.js` — Firebase Admin SDK initializer (`cert` / env vars / ADC), service-account validation, role resolver, `syncUserDocument`.
- `backend/middleware/auth.js` — `requireAdminSdkReady`, `verifyFirebaseToken` (with `checkRevoked = true`), `requireSuperAdminRole`, `requireDoctorRole`.
- `backend/routes/authRoutes.js` — Auth profile sync, registration metadata, one-time bootstrap, login/logout/failed-login logging, doctors list.
- `backend/routes/adminRoutes.js` — Admin analytics, user management, role/status updates, Firestore auth logs, doctor assignment, full RTDB CRUD.
- `backend/routes/doctorRoutes.js` — Doctor-scoped assigned appointments, status updates, assigned lab bookings, assigned prescriptions.
- `backend/routes/patientRoutes.js` — Authenticated patient simulated payment creation, patient-scoped reads (`appointments`, `orders`, `lab-bookings`), prescription metadata save.
- `backend/routes/publicRoutes.js` — Rate-limited, input-validated public `ambulance` and `contact` endpoints.
- `backend/routes/aiRoutes.js` — Authenticated, rate-limited Gemini/OpenAI proxy.
- `scripts/set-admin.js` — CLI utility (`npm run set-admin`) to grant Super Admin claim and lock bootstrap.

### 1.4 JavaScript & CSS Files
- `firebase-config.js` — Centralized Firebase client configuration (`window.VITALDESK_FIREBASE_CONFIG`).
- `auth-guard.js` — Shared client Auth & custom-claims route guard (`guardPage`, `logoutWithAudit`, `escapeHtml`).
- `h.home.css` — Shared styles for `h home page.html`, `login.html`, `register.html`.
- `home.js` — **0 bytes (empty unused file)**.

### 1.5 Configuration Files & Dependencies
- **Present:** `package.json`, `package-lock.json`, `.env`, `.env.example`, `.gitignore`, `database.rules.json`, `firestore.rules`, `start.bat`, `vitaldesk-88ef4-firebase-adminsdk-fbsvc-9a76a89368.json`.
- **Dependencies (`package.json`):** `cors` (`^2.8.6`), `dotenv` (`^18.0.10`), `express` (`^5.3.0`), `express-rate-limit` (`^8.7.6`), `firebase-admin` (`^14.6.0`), `helmet` (`^9.0.0`).
- **Missing Config Files:**
  - `firebase.json` (no Firebase CLI hosting/rules/indexes manifest).
  - `.firebaserc` (no Firebase CLI project alias file).
  - `storage.rules` (Firebase Storage is not configured or secured).
  - `firestore.indexes.json` (no explicit Firestore index manifest).
- **Duplicate / Unused / Non-runtime Files:**
  - `home.js` (0 bytes, unreferenced).
  - `myqr.jpeg` (66,410 bytes, unreferenced QR image).
  - `Hospital_Digital_Portal_VELTADEX_Presentation.pptx` (~7.95 MB presentation artifact sitting in web static root, downloadable via HTTP).
  - `backups/pre-security-hardening-2026-12-14/` (local backup snapshot; blocked from HTTP by `server.js`, still present in project directory).
  - `medician.html` lines 253–316 contain **duplicate medicine cards 7–10** (`Dextromethorphan`, `Lisinopril`, `Metformin`, `Simvastatin` each appear twice with conflicting prices).

---

## PHASE 2: FIREBASE AUDIT

| Component | Status | Findings |
|---|---|---|
| Firebase Project Connection | **CONFIGURED** | `firebase-config.js` targets `projectId: "vitaldesk-88ef4"`, `authDomain: "vitaldesk-88ef4.firebaseapp.com"`. Matches service account and `.env`. |
| Realtime Database Connection | **CONFIGURED** | Server connects via `firebase-admin/database` using `https://vitaldesk-88ef4-default-rtdb.firebaseio.com/`. Client `firebase.database()` calls were removed in favor of backend APIs; unused `firebase-database` `<script>` tags remain in `book1.html`, `medician1.html`, `lab.html`. |
| Cloud Firestore | **CONFIGURED** | Admin SDK actively reads/writes `users`, `auth_logs`, and `system_config/bootstrap`. |
| Firebase Authentication | **CONFIGURED** | Email/Password auth active (`login.html`, `register.html`). Google Sign-In (`GoogleAuthProvider`) and email verification (`sendEmailVerification`) are **NOT IMPLEMENTED**. |
| Firebase Storage | **NOT CONFIGURED** | No Storage SDK initialized in frontend or backend, no `storage.rules`, and `prep.html` does not upload actual file bytes to Storage. |
| Firebase Admin SDK | **CONFIGURED** | Initializes cleanly from `FIREBASE_SERVICE_ACCOUNT_PATH` (`vitaldesk-88ef4-firebase-adminsdk-fbsvc-9a76a89368.json`). |
| Database Rules (`database.rules.json`) | **PARTIALLY VERIFIED** | Local file locks default `.read`/`.write` to `false` and scopes patient reads/writes to `auth.uid` and admin ops to `auth.token.superAdmin === true`. However, live deployment status of this exact ruleset in Firebase Console cannot be verified via Admin SDK (which bypasses rules); notably `doctorUid` query rules are indexed (`".indexOn": ["uid", "doctorUid"]`) while doctor reads go through the backend `/api/doctor/*`. |
| Firestore Rules (`firestore.rules`) | **PARTIALLY VERIFIED** | Local file restricts `/users/{userId}` reads to owner or `superAdmin`, writes to `superAdmin`, `/auth_logs` reads to `superAdmin` (`allow write: if false`), and `/system_config` to backend Admin SDK (`allow read, write: if false`). Live deployment in Firebase Console must be confirmed manually. |
| Storage Rules | **NOT CONFIGURED** | No `storage.rules` exists. |
| Admin UID & Role Verification | **CONFIGURED** | `SUPER_ADMIN_UID` is set in `.env`, one-time bootstrap is locked (`system_config/bootstrap.completed === true`), and live Firebase Auth confirms 1 Admin (`superAdmin`) and 1 Patient (`doctor: 0`, `staff: 0`). |
| Environment Variables (`.env`) | **PARTIALLY CONFIGURED** | `PORT`, `NO_OPEN`, `CORS_ORIGIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_DATABASE_URL`, `FIREBASE_SERVICE_ACCOUNT_PATH`, `SUPER_ADMIN_UID` are `[SET]`. `ADMIN_BOOTSTRAP_KEY` is `[EMPTY]` (bootstrap disabled, safe after setup). `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL` are **NOT SET** (AI chat returns `503`). |
| URL & Project ID Consistency | **CONFIGURED** | Consistent across `firebase-config.js`, `backend/firebaseAdmin.js`, `.env`, and service account (`vitaldesk-88ef4`). |

---

## PHASE 3: ALL MODULES AUDIT

| # | Module | Status | Reality Check / Findings |
|---|---|---|---|
| 1 | **Patient Registration** | **WORKING (with gap)** | `register.html` creates Auth user, calls `POST /api/auth/register-profile`, signs out, redirects to `login.html`. Always assigns `patient` unless `SUPER_ADMIN_UID`. **Gaps:** silently `.catch(() => {})` ignores `/api/auth/register-profile` errors; dead search bar in header; no email verification. |
| 2 | **Patient Login** | **WORKING** | `login.html` validates credentials with Firebase Auth, records success (`POST /api/auth/login-event`) or failure (`POST /api/auth/failed-login`) in Firestore, supports password reset (`sendPasswordResetEmail`), and redirects to `h home page.html`. |
| 3 | **Doctor Registration** | **NOT IMPLEMENTED (Self-Signup)** | Intentionally blocked from public signup for security; Admin must promote an existing user to `doctor` in User Management (`PATCH /api/admin/users/:uid/role`). Currently **0 Doctor accounts exist** in Firebase Auth. No doctor profile/specialization onboarding UI exists. |
| 4 | **Doctor Login** | **IMPLEMENTED (Untested Live w/ 0 Doctors)** | `login.html?mode=doctor` verifies `claims.role === "doctor"` and `result.data.role === "doctor"` before redirecting to `doctor.html`. Backend guards `/api/doctor/*` with `requireDoctorRole`. Not exercised live because 0 doctor accounts exist. |
| 5 | **Admin Login** | **WORKING** | `login.html?mode=admin` checks `claims.superAdmin === true` and `result.data.isSuperAdmin === true` before redirecting to `admin.html`. `admin.html` re-verifies claims + `/api/admin/me`. |
| 6 | **Appointment Booking** | **WORKING (with minor UI gaps)** | `book1.html` -> `sessionStorage("booking")` -> `payment.html` -> `POST /api/patient/payment` saves to `/appointments` under `req.user.uid` (`1` live record confirmed). **Gaps:** `book1.html` mixes 2 hardcoded dummy doctors (`Dr. John`, `Dr. Smith` with `doctorUid = null`) alongside `/api/auth/doctors`; `doctorsc.html` booking redirect is broken (see Module 7). |
| 7 | **Doctor Scheduling** | **BROKEN / STATIC DATA** | `doctorsc.html` displays 4 hardcoded doctors/timings (not from Firebase). Clicking **Book Appointment** calls `book()` (`doctorsc.html:254`) which reads undefined variable `selectedKey` -> **throws `ReferenceError: selectedKey is not defined`**. `book.html` also shows 4 hardcoded doctors linking to `book1.html` without passing `?doctor=`. Doctors have no UI to set availability/schedules. |
| 8 | **Medicine Orders** | **WORKING (with pricing/duplicate card bugs)** | `medician.html` -> `medician1.html?name=...` -> `payment.html` -> `POST /api/patient/payment` writes to `/orders` (`1` live record confirmed). **Gaps:** `medician.html` has duplicate cards 7–10 with prices ₹20–₹87, while `medician1.html` and `patientRoutes.js` always charge `quantity * 250`. |
| 9 | **Lab Test Booking** | **WORKING (with missing patient history UI)** | `lab.html` prompts via `window.prompt()` -> `payment.html` -> `POST /api/patient/payment` saves to `/lab_bookings` (`1` live record confirmed). **Gaps:** redirects to `APP.HTML` (Appointments) after payment instead of a Lab History view; backend has `GET /api/patient/lab-bookings` (`patientRoutes.js:190`), but no HTML page displays a patient's lab bookings. |
| 10 | **Ambulance Requests** | **WORKING** | `abmbulce.html` submits publicly to rate-limited `POST /api/public/ambulance` -> RTDB `/ambulance_requests` (`1` live record confirmed), then triggers `tel:102`. |
| 11 | **Prescription Upload** | **PARTIALLY IMPLEMENTED** | `prep.html` sends only file metadata (`patient_file_name`, `file_type`, `details`) to `POST /api/patient/prescriptions` -> RTDB `/uploaded_prescriptions` (`1` live record confirmed). **The actual image/PDF file is NEVER uploaded or stored anywhere** (no Firebase Storage), and patients have no page to view uploaded prescriptions. |
| 12 | **Contact Messages** | **WORKING** | `cont.html` submits publicly to rate-limited `POST /api/public/contact` -> RTDB `/contact_messages`. Admin reads/updates/deletes messages via `/api/admin/rtdb/*` (permission_denied fixed). |
| 13 | **Patient Dashboard** | **BROKEN (`dashboard.html`)** | `dashboard.html` reads `apptsRes.items` and `ordersRes.items` (lines 222–224), whereas `GET /api/patient/appointments` returns `{ appointments }` and `GET /api/patient/orders` returns `{ orders }`, so **patient counts always display `0`**. Note: `h home page.html` works properly as the primary portal, but `dashboard.html` is broken for patients. |
| 14 | **Doctor Dashboard** | **PARTIALLY BROKEN** | `doctor.html` itself properly calls `/api/doctor/me`, `/api/doctor/appointments`, `/api/doctor/lab-bookings`, `/api/doctor/prescriptions`, and `PATCH /api/doctor/appointments/:key/status`. However, **`dashboard.html` Doctor card loader calls non-existent `GET /api/doctor/records` (returns `404` -> `"Unable to load"`)**, and 0 doctor accounts exist to verify live data. |
| 15 | **Admin Dashboard** | **WORKING** | `admin.html` loads all 6 RTDB collections, auth analytics, user management, and auth logs strictly through verified backend Admin SDK endpoints (`/api/admin/*`), with create/update/delete, doctor assignment, loading banners, and error retry. Live polling uses a 20s interval + Refresh button (not push WebSockets). |
| 16 | **User Management** | **WORKING** | `admin.html` User Management + `GET /api/admin/users`, `PATCH /api/admin/users/:uid/role`, `PATCH /api/admin/users/:uid/status` support search, role/status filter, pagination, UID copy, Super Admin demotion/disable protection, and immediate refresh-token revocation. |
| 17 | **Payment System** | **SIMULATED ONLY (NO REAL GATEWAY)** | `payment.html` triggers `POST /api/patient/payment` directly on button click with no Razorpay/Stripe/UPI transaction verification. `myqr.jpeg` is unused. Server hardcodes ₹500 appointment fee, ₹1200 lab fee, ₹250/unit medicine price. |
| 18 | **Notifications** | **NOT IMPLEMENTED** | Only transient browser `alert()` / SweetAlert2 toasts exist during active user actions. No persistent notifications, email confirmations, SMS alerts, or Firebase Cloud Messaging (FCM). |
| 19 | **Live Chat** | **PARTIALLY IMPLEMENTED / MISROUTED** | Two separate features exist: (1) Floating **AI Assistant** on `h home page.html` calling `POST /api/ai/chat` (currently returns `503` because `AI_API_KEY` is not set in `.env`); (2) **`viedo.html`** (`LIVE CHAT` / `Video Consultation`) embeds `meet.jit.si` with `roomName = "VitalDeskConsult_" + user.uid.slice(0,12)`, causing Doctor and Patient to land in **different private rooms** unless `?room=` is manually shared. No real-time text chat exists between patient & doctor. |
| 20 | **CSV Export** | **WORKING (Current Page Scope)** | `admin.html` `exportCurrentTabCsv()` exports filtered operational RTDB rows, or currently loaded page of Users (`vitaldesk-users.csv`) / Auth Logs (`vitaldesk-auth-logs.csv`). **Limitation:** User Management and Auth Logs CSV exports only export the current paginated page (e.g., 10 or 15 rows), not all filtered records across pages. |

---

## PHASE 4: BACKEND AND API AUDIT

### 4.1 API Endpoint Inventory
- **Auth (`/api/auth`):**
  - `GET /api/auth/me` (Authenticated) — syncs Firestore user doc and returns `{ uid, email, displayName, role, isSuperAdmin, accountStatus }`.
  - `POST /api/auth/register-profile` (Authenticated) — saves name and forces `patient` role (unless UID matches `SUPER_ADMIN_UID`).
  - `POST /api/auth/bootstrap-super-admin` (Authenticated + Rate-limited 5/15m + `ADMIN_BOOTSTRAP_KEY`) — currently disabled (`ADMIN_BOOTSTRAP_KEY` empty) and permanently locked in Firestore (`system_config/bootstrap.completed = true`).
  - `POST /api/auth/login-event` (Authenticated) — writes active session record in Firestore `auth_logs`.
  - `POST /api/auth/failed-login` (Public + Rate-limited 30/15m) — writes sanitized failure log without password/token.
  - `POST /api/auth/logout-event` (Authenticated) — closes active `auth_logs` session(s).
  - `GET /api/auth/doctors` (Authenticated) — lists enabled users with `customClaims.role === "doctor"`.
- **Admin (`/api/admin` — all protected by `verifyFirebaseToken` + `requireSuperAdminRole`):**
  - `GET /api/admin/me` — confirms Super Admin profile.
  - `GET /api/admin/analytics` — returns user counts, role breakdown, active sessions, login counts, top 10 recent auth events.
  - `GET /api/admin/users` — paginated, searchable, filterable Firebase Auth + Firestore user list.
  - `PATCH /api/admin/users/:uid/role` — validates role, blocks self/Super-Admin demotion, revokes refresh tokens, closes active sessions, updates Firestore.
  - `PATCH /api/admin/users/:uid/status` — enables/disables account, revokes refresh tokens if disabled, closes active sessions.
  - `GET /api/admin/auth-logs` — searchable, filterable, paginated Firestore `auth_logs`.
  - `GET /api/admin/doctors` — active doctors list.
  - `GET /api/admin/rtdb-summary` — reads all 6 RTDB collections + counts.
  - `GET /api/admin/rtdb/:collection` — reads single validated RTDB collection.
  - `POST /api/admin/rtdb/appointments` — creates appointment with validation and optional verified `doctorUid`.
  - `PATCH /api/admin/rtdb/:collection/:key` — validates status enum per collection and updates RTDB.
  - `PATCH /api/admin/rtdb/:collection/:key/assign-doctor` — verifies active doctor user and assigns `doctorUid`.
  - `DELETE /api/admin/rtdb/:collection/:key` — deletes RTDB record after verifying existence.
- **Doctor (`/api/doctor` — all protected by `verifyFirebaseToken` + `requireDoctorRole`):**
  - `GET /api/doctor/me`, `GET /api/doctor/appointments`, `PATCH /api/doctor/appointments/:key/status`, `GET /api/doctor/lab-bookings`, `GET /api/doctor/prescriptions` (all strictly scoped to `record.doctorUid === req.user.uid`).
- **Patient (`/api/patient` — protected by `verifyFirebaseToken`):**
  - `POST /api/patient/payment` (`orders`, `lab_bookings`, `appointments`), `GET /api/patient/appointments`, `GET /api/patient/orders`, `GET /api/patient/lab-bookings`, `POST /api/patient/prescriptions`.
- **Public (`/api/public`):**
  - `POST /api/public/ambulance` (rate-limited 5/15m per IP), `POST /api/public/contact` (rate-limited 5/15m per IP).
- **AI (`/api/ai`):**
  - `POST /api/ai/chat` (Authenticated + rate-limited 15/5m per UID; returns `503` until `AI_API_KEY` is configured).

### 4.2 Backend Gaps & Consistency Findings
- **Missing Endpoints:**
  - `GET /api/doctor/records` (referenced by `dashboard.html:214` -> causes `404` for doctors).
  - `GET /api/patient/prescriptions` (no read endpoint for a patient to view uploaded prescriptions).
  - Patient cancel/reschedule endpoint (`PATCH /api/patient/appointments/:key`).
- **Duplicate Submissions:** No idempotency keys on `POST /api/patient/payment` or `POST /api/public/*`.
- **API Response Field Consistency:** `patientRoutes.js` returns `{ appointments }`, `{ orders }`, `{ labBookings }` while `dashboard.html` expects `.items`.
- **Full-Collection Scans:** `fetchUserOwnedCollection` (`patientRoutes.js`), `fetchDoctorScopedCollection` (`doctorRoutes.js`), and `readRtdbCollection` (`adminRoutes.js`) read the entire RTDB node `.once("value")` and filter in Node memory. Safe at small scale, will degrade if collections grow to thousands of records (should use RTDB `orderByChild("uid").equalTo(uid)` queries matching `database.rules.json`).
- **Full Auth Logs Scan:** `GET /api/admin/analytics` and `GET /api/admin/auth-logs` fetch all `auth_logs` documents into memory before filtering/paginating.

---

## PHASE 5: SECURITY AUDIT

- **Authentication & Role Separation:** Verified strong. `verifyFirebaseToken` enforces `getAuth().verifyIdToken(idToken, true)` (revoked-token checking) and re-fetches `userRecord.customClaims` + `userRecord.disabled`. Admin routes enforce both `req.user.isSuperAdmin` and `SUPER_ADMIN_UID`. Doctor routes require `role === "doctor"` and scope records to `doctorUid`.
- **Privilege Escalation:** Protected. Public `/api/auth/register-profile` forces `patient` role; `ADMIN_BOOTSTRAP_KEY` is empty and Firestore `system_config/bootstrap` is locked; Super Admin cannot be demoted or disabled via `/api/admin/users`.
- **Exposed Secrets / Static Root Protection:**
  - Server-side `serviceAccountKey` / `vitaldesk-88ef4-firebase-adminsdk-*.json`, `.env`, `server.js`, `package.json`, `/backend`, `/scripts`, `/backups`, `/node_modules`, and dotfiles are blocked with `403 Forbidden` in `server.js` (live-verified).
  - Frontend `firebase-config.js` contains only standard public Firebase Web App config (API key, Project ID, App ID) — no Admin SDK secrets.
  - **Risk:** `Hospital_Digital_Portal_VELTADEX_Presentation.pptx` in root is NOT blocked by `server.js` static rules.
  - **Git Risk:** Ensure `.env` and `vitaldesk-88ef4-firebase-adminsdk-*.json` were never committed in prior Git history before pushing to GitHub.
- **CORS & Security Headers:**
  - `helmet` is active with `contentSecurityPolicy: false` (to allow CDN scripts & inline `<script>` / `onclick` handlers across existing HTML pages, leaving CSP disabled).
  - `CORS_ORIGIN=http://localhost:3000` is configured in `.env`.
- **Password & Token Handling:** No passwords or ID tokens are stored in Firestore or RTDB; `failed-login` logs only email, error code, and provider. `admin.html` and `dashboard.html` read tokens dynamically via Firebase Auth SDK.
- **File Upload Validation:** **Gap (Medium/High if Storage added later):** `prep.html` checks `file.name` and `file.type` only; `patientRoutes.js` validates metadata string length (`200` chars) without MIME/extension allowlisting or size checks, and stores no actual file.
- **Public Endpoint Rate Limiting & Abuse:** `publicRoutes.js` limits ambulance and contact to `5 requests / 15 min` per IP (IP-based without CAPTCHA; requires `app.set("trust proxy", 1)` if deployed behind Nginx/Render/Vercel reverse proxy!).

---

## PHASE 6: UI AND FUNCTIONALITY AUDIT

- **Navigation Links:** Local `href` and `src` audit found **0 missing local files**. However, `dashboard.html` has no link from `h home page.html`, and `lab.html` / `prep.html` have no user-accessible history pages linked after submission.
- **Runtime / Console Bugs Found:**
  1. `doctorsc.html:254` — Clicking **Book Appointment** throws `ReferenceError: selectedKey is not defined`. Also `showDoctor(key)` uses implicit global DOM ID `name`, which can conflict with `window.name`.
  2. `dashboard.html:214` — Doctor login triggers a `404` network error calling `/api/doctor/records`.
  3. `dashboard.html:222-224` — Patient dashboard reads `.items` instead of `.appointments` / `.orders`, leaving counts stuck at `0`.
  4. `register.html:117-120` — Header search input and button have no JavaScript event listeners (non-functional).
  5. `medician.html:196-197` — Search magnifying glass `<button>` has no click handler (live `input` listener works).
  6. `cont.html:26` — `background: url('')` triggers an unnecessary empty asset request on load.
- **Mobile Responsiveness:**
  - `admin.html`, `doctor.html`, `medician.html`, `doctorsc.html`, `abmbulce.html`, `cont.html`, `h.home.css` include `@media` breakpoints.
  - `dashboard.html` lacks `<meta name="viewport">` and has a fixed `220px` sidebar + `margin-left: 220px` with NO mobile `@media` rule (breaks layout on mobile screens).
  - `medician1.html` sets `html, body { height: 100%; overflow: hidden; }`, clipping content on small screens.
- **Broken / External Images:** `h home page.html`, `book.html`, `lab.html`, and `medician.html` depend on external image URLs (`bing.net`, `vecteezy.com`, `pexels.com`, `imimg.com`, `mydiagnostics.in`, `flaticon.com`) which fail in offline/strict-firewall environments. `medician.html` also uses several inline base64 images.
- **Loading Indicators & Feedback:**
  - `admin.html`, `payment.html`, `abmbulce.html`, `cont.html`, `APP.HTML`, `oderhistry.html` now show loading states, disable submit buttons, and report backend errors.
  - `register.html` silently ignores `/api/auth/register-profile` errors (`.catch(() => {})`) and uses blocking `alert()`.
  - `lab.html` relies on browser `prompt()` dialogs with no phone format validation prior to `payment.html`.

---

## PHASE 7: LIVE TESTING RESULTS

### 7.1 Actual Live Unmocked Tests Executed (`audit_live_checks.js`)
Executed directly against **live Firebase project `vitaldesk-88ef4`** and **unmocked Express `server.js`** during this audit:
1. **Firebase Admin SDK Initialization:** `ADMIN_SDK_READY: true` using `vitaldesk-88ef4-firebase-adminsdk-fbsvc-9a76a89368.json`.
2. **Firebase Authentication Live Read:** Connected successfully; observed **2 total users** (`admin: 1`, `doctor: 0`, `patient: 1`, `staff: 0`).
3. **Cloud Firestore Live Read:** Connected successfully; observed `users: 2`, `auth_logs: 16`, `system_config/bootstrap.completed: true`.
4. **Firebase RTDB Live Read (Before & After Identical):** Observed existing records intact (`appointments: 1`, `orders: 1`, `lab_bookings: 1`, `ambulance_requests: 1`, `uploaded_prescriptions: 1`, `contact_messages: 0`).
5. **Firebase RTDB Live Write -> Read -> Update -> Read -> Delete Persistence Check:** Created temporary test record (`contact_messages` with `name: "__AUDIT_TEMP_TEST__"`), read back `"New"`, updated status to `"Resolved"`, read back `"Resolved"`, deleted temporary record, verified `exists() === false`, and verified all baseline collection counts unchanged.
6. **Live Express HTTP & Access Control Checks (18 checks passed):**
   - `200 OK` on `/`, `/admin.html`, `/doctor.html`, `/dashboard.html`.
   - `403 Forbidden` on `/.env`, `/server.js`, `/database.rules.json`, `/firestore.rules`, `/vitaldesk-88ef4-firebase-adminsdk-fbsvc-9a76a89368.json`, `/backend/firebaseAdmin.js`.
   - `401 Unauthorized` on unauthenticated `/api/auth/me`, `/api/admin/rtdb-summary`, `/api/admin/users`, `/api/doctor/appointments`, `/api/patient/appointments`, `/api/ai/chat`.
   - `400 Bad Request` on malformed `POST /api/public/contact` and `POST /api/public/ambulance`.

### 7.2 Mocked Integration Suites (Previously Executed — NOT Live End-to-End Authenticated Browser Tests)
- `verify_admin_rtdb_crud.js` (**Mocked Firebase Auth/RTDB/Firestore**, passed prior to audit): verified Admin RTDB CRUD (`200`/`201`/`400`/`404`) and `403` enforcement against simulated Patient/Doctor tokens.
- `verify_payment.js` (**Mocked Firebase Auth/RTDB**, passed prior to audit): verified patient payment `POST /api/patient/payment` and cross-patient isolation (`uid-pat-a` vs `uid-pat-b`).

### 7.3 Not Tested Live in Browser During This Audit
- Interactive browser sign-in, UI rendering/CSS clicks, password reset emails, Doctor Portal authenticated workflow (0 Doctor users exist in Auth), AI Chat live Gemini/OpenAI reply (`AI_API_KEY` missing), and live client-side rule enforcement for `database.rules.json` / `firestore.rules` in Firebase Console.

---

## PHASE 8: FINAL AUDIT REPORT

### A. COMPLETED SETUP
- Firebase project `vitaldesk-88ef4` linked across `firebase-config.js`, `.env`, `backend/firebaseAdmin.js`, and service account JSON.
- Super Admin UID configured in `.env`, Super Admin claim verified in Auth, and one-time bootstrap permanently locked in Firestore (`system_config/bootstrap`).
- Express server with `helmet`, `cors`, API rate limiting, and `403` blocking of `.env`, rules, backend files, backups, and service account JSON.
- Admin Panel RTDB integration (`admin.html` + `adminRoutes.js`), User Management, Firestore Auth Analytics & Logs, Doctor Portal backend isolation (`doctorRoutes.js`), Patient payment/order/appointment history APIs (`patientRoutes.js`), and rate-limited Public Contact & Ambulance endpoints (`publicRoutes.js`).

### B. INCOMPLETE SETUP
- **Firebase Rules Deployment Verification & CLI Manifests:** `database.rules.json` and `firestore.rules` exist locally, but `firebase.json` and `.firebaserc` are missing and live rule deployment status could not be verified via Admin SDK.
- **AI Assistant:** Backend proxy (`aiRoutes.js`) and UI (`h home page.html`) are built, but `AI_API_KEY`, `AI_PROVIDER`, and `AI_MODEL` are not set in `.env`.
- **Doctor Accounts & Scheduling:** Doctor portal backend/UI exist, but **0 Doctor accounts exist** in Firebase Auth and doctor schedule selection relies on static HTML arrays.
- **Prescription Upload:** Metadata logs to RTDB (`prep.html`), but actual prescription files are never stored in Firebase Storage.
- **Dashboard Metrics:** `dashboard.html` was wired to wrong JSON keys / missing doctor endpoint.

### C. NOT CONFIGURED
- **Firebase Storage & `storage.rules`** (no binary file upload storage).
- **Payment Gateway Integration** (Razorpay / Stripe / UPI verification — currently simulated).
- **Email/SMS/Push Notifications** (no FCM, Nodemailer, or SMS provider; email verification not sent on signup).
- **Google OAuth Sign-In** (Email/Password only).
- **Reverse Proxy `trust proxy`** setting in `server.js` (needed before cloud deployment so `express-rate-limit` tracks client IPs instead of proxy IP).
- **Real-Time Doctor-Patient Text Chat / Shared Video Room Routing** (`viedo.html` uses per-user Jitsi room IDs unless `?room=` is shared manually).

### D. BROKEN FEATURES
1. **Doctor Schedule Booking Redirect (`doctorsc.html:254`):**
   - **Exact Problem:** `book()` uses `doctors[selectedKey]` where `selectedKey` is never declared or updated in `showDoctor(key)`, throwing a `ReferenceError` and breaking navigation to `book1.html`. Also uses bare `name` global colliding with `window.name`.
   - **Priority:** **High**
   - **Recommended Fix:** Store `let selectedKey = "";` in `showDoctor(key)` and replace implicit element globals (`name`, `card`, etc.) with `document.getElementById(...)`.
2. **Simple Dashboard Patient & Doctor Counters (`dashboard.html:214, 222-224`):**
   - **Exact Problem:** Patient block reads `apptsRes.items` and `ordersRes.items` instead of `apptsRes.appointments` and `ordersRes.orders` (always shows `0`). Doctor block fetches non-existent `/api/doctor/records` (`404` error). Also lacks mobile viewport/responsive sidebar CSS.
   - **Priority:** **High**
   - **Recommended Fix:** Update patient counters to use `apptsRes.appointments` and `ordersRes.orders`; fetch `/api/doctor/appointments`, `/api/doctor/lab-bookings`, and `/api/doctor/prescriptions` via `Promise.all`; add `<meta name="viewport">` and `@media` sidebar styles.
3. **Doctor-Patient Video Room Mismatch (`viedo.html:26-27`, `doctor.html:109`, `h home page.html:155`):**
   - **Exact Problem:** Without `?room=...`, each user joins `"VitalDeskConsult_" + user.uid.slice(0, 12)`, placing the patient and doctor in different Jitsi rooms.
   - **Priority:** **Medium**
   - **Recommended Fix:** Generate deterministic appointment room IDs (e.g. from appointment key) and surface a "Join Consultation" link on both `APP.HTML` and `doctor.html`.
4. **Header Search Bar on Sign-Up (`register.html:117-120`):**
   - **Exact Problem:** Search input and button markup exist with zero JavaScript attached.
   - **Priority:** **Low**
   - **Recommended Fix:** Either attach the search script or remove the non-functional search container on `register.html`.
5. **Medicine Card Duplicates & Price Mismatch (`medician.html:206-316`, `medician1.html:104`, `patientRoutes.js:56`):**
   - **Exact Problem:** Cards 7–10 are duplicated with conflicting prices (e.g., Simvastatin ₹40 and ₹80), while checkout charges a flat ₹250/unit regardless of medicine.
   - **Priority:** **Medium**
   - **Recommended Fix:** Remove duplicate cards 7–10 and move authoritative per-medicine price map to the backend (`patientRoutes.js`) matching `medician.html`.

### E. SECURITY RISKS
1. **Unverified Live Firebase Security Rules Deployment (`database.rules.json`, `firestore.rules`):**
   - **Priority:** **Critical**
   - **Exact Problem:** Local rule files are well-structured, but no `firebase.json` exists and live rules in Firebase Console must be confirmed deployed (especially Firestore `/auth_logs` and RTDB default deny).
   - **Recommended Fix:** Create `firebase.json` / `.firebaserc` and deploy/verify `database.rules.json` and `firestore.rules` via `firebase deploy --only database,firestore:rules`.
2. **Simulated Payment Endpoint Marks Orders/Appointments as Paid (`payment.html`, `backend/routes/patientRoutes.js:36-156`):**
   - **Priority:** **Critical (before production / paid launch)**
   - **Exact Problem:** Any authenticated user can `POST /api/patient/payment` directly without a verified payment gateway signature, creating `"Paid"` / `"Paid & Pending"` records for free.
   - **Recommended Fix:** Integrate Razorpay/Stripe order creation + server-side HMAC signature/webhook verification before marking records `"Paid"`.
3. **Public Presentation File Served Over HTTP (`server.js:94-99`, `Hospital_Digital_Portal_VELTADEX_Presentation.pptx`):**
   - **Priority:** **Low**
   - **Exact Problem:** A 7.95 MB `.pptx` file in the workspace root is downloadable via HTTP because `server.js` serves the entire root folder (`BLOCKED_EXACT` does not block it). Same for `backups/` if someone ever removes `/backups` from `BLOCKED_PREFIXES`, or unused `myqr.jpeg`.
   - **Recommended Fix:** Move source HTML/CSS/client JS into a dedicated `public/` folder or add `.pptx` / `myqr.jpeg` cleanup outside the web root.
4. **Disabled Content Security Policy (`server.js:23-28`) & Missing `trust proxy`:**
   - **Priority:** **Medium**
   - **Exact Problem:** `contentSecurityPolicy: false` leaves XSS mitigation reliant only on `escapeHtml()` / `textContent`; missing `app.set("trust proxy", 1)` breaks per-IP rate limiting behind reverse proxies.
   - **Recommended Fix:** Enable `app.set("trust proxy", 1)` in `server.js` for production hosting, tighten `CORS_ORIGIN` to the production domain, and progressively migrate inline JS handlers to external scripts so CSP can be enabled.
5. **Silent Registration Profile Error Swallowing (`register.html:236`) & Full-Table RTDB Scans (`backend/routes/*`):**
   - **Priority:** **Medium**
   - **Exact Problem:** `fetch("/api/auth/register-profile").catch(() => {})` hides backend failures during signup; `patientRoutes.js` and `doctorRoutes.js` read whole RTDB collections in memory (performance/DoS risk at scale).
   - **Recommended Fix:** Check `res.ok` on `/api/auth/register-profile` and switch RTDB user/doctor lookups to indexed `.orderByChild("uid").equalTo(uid)` / `.orderByChild("doctorUid").equalTo(doctorUid)` queries.

### F. MISSING FEATURES
- **Actual Prescription File Storage:** Firebase Storage upload + download URLs + Admin/Doctor file viewer + patient "My Prescriptions" page.
- **Patient Lab Bookings History Page:** Backend `GET /api/patient/lab-bookings` exists, but no frontend page renders it.
- **Patient Appointment Cancellation / Rescheduling.**
- **Admin CSV Export Pagination Completeness:** Exporting all filtered Users / Auth Logs instead of only the current page.
- **Real Doctor Schedule Management:** Storing doctor profiles, specializations, and weekly availability slots in Firebase instead of hardcoded `doctorsc.html` / `book.html` HTML.
- **Automated Notifications:** Email/SMS/FCM confirmations for appointments, lab reports ready, medicine dispatch, and ambulance requests.

### G. LIVE TEST RESULTS (Summary)
- **Live Connectivity (Verified 2026-12-14):** Admin SDK initialized, Firebase Auth (`2` users), Firestore (`2` users, `16` auth logs, bootstrap locked), and RTDB (`1` appointment, `1` order, `1` lab booking, `1` ambulance request, `1` prescription, `0` contact messages) all connected live.
- **Live RTDB Temp CRUD Test (Verified):** Created, read, updated, and deleted a temporary `contact_messages` record cleanly without touching any existing records.
- **Live HTTP Endpoint Protection (Verified):** 18 checks passed (`200` on HTML routes, `403` on `.env`/keys/rules/backend, `401` on protected APIs without token, `400` on invalid public inputs).
- **Still Requiring Live Verification:** Interactive browser test with signed-in Patient, Doctor (after creating a Doctor user), and Super Admin sessions, plus AI Assistant test once `AI_API_KEY` is configured.

### H. REQUIRED CONFIGURATION (Before Production Deployment)
1. **`.env` (Production Values):**
   - `NODE_ENV=production`, `NO_OPEN=1`, `CORS_ORIGIN=https://<your-production-domain>`
   - Configure `AI_API_KEY`, `AI_PROVIDER` (`gemini` or `openai`), and `AI_MODEL` in `.env` (or disable AI widget on `h home page.html` if unused).
   - Keep `ADMIN_BOOTSTRAP_KEY=` blank since bootstrap is complete, and keep `SUPER_ADMIN_UID`, `FIREBASE_PROJECT_ID`, `FIREBASE_DATABASE_URL`, and `FIREBASE_SERVICE_ACCOUNT_PATH` (or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY` env vars on cloud hosts).
2. **Firebase Console:**
   - Confirm `database.rules.json` is published in **Realtime Database -> Rules**.
   - Confirm `firestore.rules` is published in **Cloud Firestore -> Rules**.
   - Create/assign at least one active **Doctor** user via Admin Panel -> User Management if Doctor Portal is needed at launch.
   - Configure **Firebase Storage + `storage.rules`** if real prescription uploads are required.
   - Add your production hostname under **Firebase Authentication -> Settings -> Authorized Domains**.
3. **Payment Gateway (Mandatory if charging real money):**
   - Configure Razorpay/Stripe keys server-side and verify payment signatures before writing `"Paid"` status.

### I. DEPLOYMENT READINESS
**Verdict: NOT READY FOR PUBLIC PRODUCTION DEPLOYMENT YET** (Ready for **local/staging UAT** with simulated payments).

**Blocking Items Before Go-Live:**
1. Fix `doctorsc.html:254` (`selectedKey` `ReferenceError`) and `dashboard.html` metric field/endpoint mismatches.
2. Replace simulated payment checkout with verified payment gateway integration (or clearly label as Booking/COD Request instead of Paid).
3. Implement real Firebase Storage file upload + `storage.rules` if accepting patient prescriptions (or disable the file picker until Storage is wired).
4. Configure `AI_API_KEY` in `.env` (or remove/hide AI Chat button so users don't hit `503`).
5. Confirm `database.rules.json` and `firestore.rules` are deployed in Firebase Console, create `firebase.json`, enable `app.set("trust proxy", 1)` for hosted environments, and move static web assets into a dedicated `public/` directory (removing `.pptx` and backups from web-servable root).
