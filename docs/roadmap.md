# KUSHAL — Master Development Roadmap
**Version:** 1.0 — Proposed for joint approval | **Date:** 17 December 2026 (IST)
**Team:** Niki Kumari (leader, frontend/repository) & Nilesh Kumar (backend/AI/cloud)
**Tagline:** Care without distance. Well-being across generations.

This is the shared planning document for two independent Codex conversations. Do not start implementing until both members approve it. Replace the old CareNest AI name with Kushal throughout. The roadmap describes planned work, not completed features or tested results.

## 1. Purpose, scope and boundaries

Kushal helps geographically separated families and authorized caregivers organize daily non-clinical care. A parent can record an infant's feeding, sleep and diaper activities; an elderly person can confirm check-ins and existing clinician-prescribed medication reminders; a remote family member can review explicitly shared records and coordinate a follow-up. Winter conditions are a first-class context, not just a seasonal visual theme. The differentiator is the closed loop from a recorded observation to personalized routine analysis, explicit reasons, an actionable caregiver alert, acknowledgement and resolution.

The application is a family coordination and well-being tool, not a diagnostic tool, medical device, emergency response service or replacement for a clinician. Missing observations are not proof of missed activities. A completed reminder is a self-reported confirmation. Absence of alerts is not proof of safety. Do not infer infant hunger, pain, illness or emotions from audio/video. No medication changes, dosing recommendations, or individualized medical advice. Urgent concerns should direct the user to appropriate human/emergency assistance without waiting on the application. Public demo must use fictional data only.

Target users: parents, elderly users, remote working professionals, family administrators and authorized caregivers. Start with one household, then multiple households with strict isolation.

## 2. Event constraints (verified on 17 Dec 2026)

- Winter Hacks: 17 Dec 8 AM to 20 Dec midnight IST. Both members check in and meet eligibility independently; student enrollment verification is mandatory. One team submission.
- Submit a public repository, concise writeup and accessible YouTube video under 3 minutes. Demonstrate actual AWS usage and actual working features in the video. Disclose Codex/other AI tools, credit external assets and libraries, respect licenses and event build window.
- Criteria: impact, AWS usage, design/usability, execution and demonstration. Prioritize a complete user workflow over unfinished breadth.
- Official links: https://www.wemakedevs.org/aws/winter and https://www.wemakedevs.org/aws/winter/rules
- Internal submission target: 20 Dec 2026, 9 PM IST (three-hour margin). Check actual submission portal before recording.

## 3. Release priorities

| Priority | Product scope | Exit criterion |
|---|---|---|
| P0 — hackathon | Auth; family circle; elderly/baby profiles; scheduled tasks; observations; shared timeline; winter readings and labelled weather; personalized routine deviations; grouped caregiver alert with evidence; acknowledge/resolve; bounded Bedrock text assistant; functional fictional demo; AWS deployment | Two independent authenticated accounts complete the same cloud care workflow without hardcoded responses |
| P1 — if time permits | Automated caregiver notification/email through SNS, richer charts, Hindi UI, care invitations improvements, read-only speech interface, full export/deletion workflow, live forecast/AQI if provider is verified | Tested, visible in demo or explicitly labelled unavailable |
| P2 — after hackathon | Robust notifications/outbox, fully supported consent lifecycle, protected S3 uploads, multilingual voice, model experimentation, IoT, accessibility audits, privacy/legal review, multi-family pilot | Production assessment before any real sensitive records |
| Research-only | Cry/audio/video, wearables, Isolation Forest evaluation | No diagnosis or medical claims; evidence and validation before use |

P0 scheduling is EventBridge Scheduler or a single scheduled Lambda rule scanning due tasks, not browser timers. Choose one implementation. SNS delivery is desirable but in-app persisted alerts work independently. Authentication, permissions, synthetic isolation, safe deletion/revocation behavior and reliable core loop cannot be postponed; when self-service export/deletion is not ready, do not open production onboarding. S3 is optional for future authorized uploads and is not needed for P0. Bedrock spike early; if model access fails, keep deterministic care assistant explicitly labelled fallback and disclose Bedrock as unavailable, not integrated.

## 4. Roles & authority

| Workstream | Niki | Nilesh |
|---|---|---|
| GitHub | Owner, create repo and add teammate, branch policy, PR merges | PRs, review, no unsolicited shared changes |
| UI | All frontend, branding, accessible design, mobile, mock adapters, auth screens, integration | Document response shape, support integration |
| APIs & data | Contract reviewer, consume generated/handwritten types | FastAPI, schemas, repos, seed, auth/permissions, jobs, AI |
| AWS | Amplify config and frontend deployment with coordination | IAM, SAM, API Gateway, Lambda, DynamoDB, Cognito, scheduled checks; Bedrock and SNS spike |
| Shared | Architecture, contracts, end-to-end testing, demo and submission | Same |

Access model: user account and care recipient are separate entities. Family roles: admin, parent, self, remote_member, caregiver. Admin manages membership/profile grants (not unrestricted access to another person's records without authorization). Parent manages authorized child profiles; self can view/update personal care profile and manage sharing; caregiver can read assigned records and log tasks; remote_member can read granted profiles and acknowledge/assign where permitted. Check active membership, consent/guardian authority, profile scope and action permission on every server operation. Audit membership changes, record updates, alert actions and exports; log no sensitive content.

## 5. Architecture

One modular backend and same REST API for both environments. No premature microservices.

```mermaid
flowchart TD
  U[Family / caregiver browser] --> FE[React + TypeScript on Amplify]
  FE --> AUTH[Cognito user pool]
  AUTH --> FE
  FE -->|HTTPS access token| GW[API Gateway HTTP API]
  GW --> API[Lambda: FastAPI + Mangum]
  API --> P[Membership, consent and permission checks]
  P --> MOD[Care profiles, routines, observations]
  P --> ENG[SilentSense + WinterShield]
  P --> CHAT[Grounded care assistant]
  MOD --> DB[(DynamoDB)]
  ENG --> DB
  ENG --> ENV[Weather provider / labelled manual input]
  ENG --> AL[Persist alert and follow-up state]
  AL --> DB
  AL --> SNS[SNS: optional authorized notification]
  CHAT --> DB
  CHAT --> BR[Bedrock + guardrail]
  EV[EventBridge scheduled check] --> JOB[Lambda job handler]
  JOB --> DB
  JOB --> ENG
  API --> CW[CloudWatch redacted telemetry]
  JOB --> CW
```

Local: React Vite at localhost:5173, FastAPI at localhost:8000, SQLite behind repository interface. Frontend uses one typed API adapter (real or mock selected explicitly). Dev-only seeded identities must be local, signed/validated and disabled in AWS; no anonymous bypass. Cloud: Amplify SPA hosting, Cognito bearer access token, API Gateway JWT authorizer, Lambda, DynamoDB; validate token issuer/client/expiry/token_use/scopes and membership at backend. Separate scheduled job entrypoint, never expose scheduled jobs as unauthenticated HTTP routes. Amplify does not directly access database/Bedrock. All cloud writes performed through backend IAM roles. Use HTTPS, least privilege, rate limits, redacted logs and explicit CORS origin list.

AWS deployment decision: verify supported region, account plan, service/model quotas and access before provisioning. Use same region wherever possible; no assumed Bedrock model or credit. AWS Builder ID is a learning/profile identity, not GitHub or AWS resource-account credentials. Each member has independent GitHub and AWS authorized access; no root login sharing or access keys in chat/repo. Nilesh owns the project AWS account/stack configuration; Niki gets only the access necessary for frontend hosting. Confirm resource spending with the team, budget alerts are NOT hard limits.

Official implementation references:
- https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html
- https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-use-converse-api.html
- https://docs.aws.amazon.com/amplify/latest/userguide/monorepo-configuration.html
- Verify current versions and pricing against official docs during implementation.

## 6. Technology choices

| Layer | Technology |
|---|---|
| UI | React, TypeScript, Vite, Tailwind CSS, React Router, TanStack Query, React Hook Form/Zod, Recharts, Lucide |
| Tests | Vitest/Testing Library; Playwright smoke flows |
| REST | Python 3.12 (proposed), FastAPI, Pydantic, Uvicorn, pytest |
| Local data | SQLite (persistent local file, gitignored) |
| Cloud | Boto3, Mangum, AWS SAM, API Gateway HTTP API, Lambda, DynamoDB on-demand |
| Identity | Cognito user pool and public browser app client, no client secret; OAuth PKCE/managed login or approved SDK flows |
| Intelligence | Python statistics: median/MAD, recent historical windows, deterministic context rules; Bedrock Converse for grounded read-only support |
| Scheduled reminders/notifications | EventBridge scheduled job, in-app alerts, SNS when configured |
| Hosting/observability | Amplify Hosting, CloudWatch, billing budget alerts |
| Versioning | GitHub; npm lockfile and pinned Python dependencies |

Select compatible package versions at setup; commit lockfiles. Keep Vite public variables non-secret. Suggested Node active LTS (verify tool compatibility), Python 3.12 matching the selected Lambda runtime, Git and AWS CLI v2/SAM CLI. Niki and Nilesh should use the same versions.

## 7. User journeys, modules and page map

| Page | Route | Required behavior |
|---|---|---|
| Landing | / | Clear message, BabyCare/ElderCare/WinterShield, login, explore fictional demo, privacy limitations |
| Login / registration | /login, /register | Cognito flow, verify email, logout/recover account, accessible validation |
| Onboarding | /onboarding | Create care circle, add authorized profile, timezone, consent and routine preferences |
| Dashboard | /dashboard | Profile cards, today's tasks, unread alerts, weather timestamp, shared timeline |
| BabyCare | /baby/:profileId | Feeding/sleep/diaper records, observations, scheduled tasks, charts, notes |
| ElderCare | /elder/:profileId | Large daily check-in, prescribed reminder confirmation, routine and activity log, contacts |
| WinterShield | /environment | Outdoor temperature/forecast if available, indoor manual/simulated readings, source/time, stale warning |
| CareInsights | /insights | Personal baseline vs recorded values, missing data markers, transparent evidence |
| CareBridge | /family | Membership, authorized caregiver access, role grants, assignments, timeline |
| CareAlert | /alerts | Filter by profile and status; explanation, acknowledge, assign, resolve/dismiss plus reason |
| Assistant/CareVoice | /assistant | Read-only chat grounded in authorized records, safe refusal, source references; Hindi when possible |
| Settings/CareVault | /settings | Account, preferences, consent, access revocation, deletion/data request, accessibility |
| Demo Lab | /demo | Isolated fictional family, repeatable simulated observations, real analysis, reset scoped demo |
| Not found | * | Helpful navigation back |

Use calm sage/forest green, off-white surfaces, warm amber for follow-up, red only for clearly labelled important errors, high-contrast text, keyboard access, large click targets, responsive desktop/mobile. Do not rely on color alone. Reduced-motion support; no distracting animation in care or alert flows. Provide visible focus, proper form labels, loading skeletons, empty/error/offline states, data freshness and a retry action. Large-text mode, English/Hindi labels if implemented, avoid tiny charts. Acknowledge alert is not resolve. SOS if implemented is an explicit human contact/link with confirmation, never claims automatic emergency dispatch.

### Central workflow — the demo must prove this
1. An authorized caregiver signs in, selects Sunita (fictional elderly profile), records a lower-than-usual activity observation and simulated indoor reading.
2. Scheduled check finds a pending expected check-in after its grace period.
3. SilentSense uses valid historical observations in equivalent time windows; missing data is separate.
4. WinterShield records source and freshness and supplies relevant context.
5. Engine creates one grouped follow-up alert with reasons, evidence IDs and an operational priority; no inferred diagnosis.
6. Rahul (authorized remote member) sees persisted alert in another browser session; acknowledges and assigns follow-up.
7. Caregiver completes a check-in, records follow-up note, resolves alert; both sessions refresh timeline.
8. BabyCare records Aarav's feeding/sleep, shows trend and an ordinary missing-record reminder.
9. Assistant reads authorized records to answer next activity or summarize the alert; never makes medication decisions.

## 8. Shared data model (freeze jointly before coding)

All IDs opaque UUID strings; user identity is Cognito sub (local equivalent in dev). UTC RFC3339 timestamps on wire; IANA timezone on family/profile, due occurrences derived in timezone then stored UTC. Dates for daily views calculated in profile timezone. All persisted records carry family_id where relevant. No real name, clinical record or PII in shared demo fixtures.

| Entity | Key attributes |
|---|---|
| User | user_id, display_name, preferred_language, created_at |
| Family | family_id, name, timezone, owner_user_id |
| Membership | family_id, user_id, role, profile_grants, active, joined_at |
| CareProfile | profile_id, family_id, display_name, profile_type baby/elderly, timezone, consent_status, permitted context, optional contact |
| Routine | routine_id, family_id, profile_id, routine_type, title, local time, weekdays, timezone, grace_minutes, active, assigned_user_id |
| TaskOccurrence | task_id, routine_id, profile_id, family_id, due_at, status pending/completed/missed/skipped, completed_at/by, version |
| Observation | observation_id, family_id, profile_id, observation_type, value, unit, occurred_at, source manual/sensor/simulated, recorded_by |
| EnvironmentReading | reading_id, family_id, profile_id, location scope indoor/outdoor, temp_c, humidity_pct (optional), source manual/simulated/provider, observed_at, freshness |
| Alert | alert_id, family_id, profile_id, type, priority review/follow_up, status new/acknowledged/assigned/resolved/dismissed, reasons, evidence_ids, created_at, assigned_user_id, updated_at, version, dedupe_key |
| TimelineEvent | event_id, family_id, profile_id, actor_id, event_type, referenced_id, created_at |
| AuditEvent | event_id, actor_id, family_id, action, target_id, time, result (no observation contents) |
| DemoSession | session_id, permitted participants, family_id, expires_at, revision |

DynamoDB proposal: single care table with PK=FAMILY#family_id and SK=TYPE#id for family-scoped entities; separate user membership access index keyed by USER#id and family; GSI for profile/history access and a due-task index for scheduling (status/due-time buckets). Avoid scanning all records on every request; queries must paginate. Use conditional writes for task completion, alert state/version transitions, deduplication keys and idempotent requests. Create a transaction where grouped alert and timeline state must stay consistent. Validate design against access patterns before implementing. SQLite should implement equivalent semantics and constraints, not an unrelated schema. Retention + isolated demo TTL; TTL is cleanup, never authorization. For a P0 tiny test dataset, simple indexed queries are acceptable; document scale limitations.

## 9. API contract v1 (both members must approve)

Base /api/v1. JSON snake_case, no client-supplied authority. Access token as Authorization: Bearer <token>; family context in path. Return 201 for creation, 200/204 for successful operations, 400/422 invalid data, 401 bad/missing auth, 403 unauthorized, 404 for absent or inaccessible resources when appropriate, 409 conflict, 429 rate limit, 503 integration unavailable. Error envelope: {"error":{"code":"VALIDATION_ERROR","message":"Readable safe message","request_id":"...","details":[]}}. List: {"items":[],"next_cursor":null}. Cursor opaque, limit default 20/max 100. Idempotency-Key on observation creation/task completion and demo actions; same key replay returns same result, mismatched payload rejected. Mutation responses use canonical saved object, version for conflicts. FastAPI OpenAPI and committed docs/openapi.yaml must match; frontend builds against it.

F = /families/{family_id}; P = F/profiles/{profile_id}. Prepend /api/v1 to each path.

| Method | Path | Purpose |
|---|---|---|
| GET | /health | Minimal readiness, no secrets or data |
| GET | /me | Current account and authorized memberships |
| GET, POST | /families | List/create circles |
| GET, PATCH | F | Read/update authorized family |
| GET, POST | F/memberships | List authorized members / create invite or grant workflow |
| PATCH, DELETE | F/memberships/{user_id} | Update/revoke role or grants (authorized admin) |
| GET, POST | F/profiles | List/create authorized profiles |
| GET, PATCH, DELETE | P | Profile metadata, consent, authorized removal |
| GET, POST | P/routines | Schedule list/create |
| PATCH, DELETE | P/routines/{routine_id} | Edit/deactivate schedule |
| GET | F/tasks?date=YYYY-MM-DD&profile_id=... | Daily occurrences |
| POST | F/tasks/{task_id}/complete | Self-reported completion |
| POST | F/tasks/{task_id}/skip | Explicit skip with note |
| GET, POST | P/observations | Filtered history/add log |
| GET, POST | P/environment | Read/write indoor observations |
| GET | P/weather | Provider result or explicitly unavailable |
| GET | P/insights | Baselines, observed values, evidence and flags |
| GET | F/timeline | Shared events visible to caller |
| GET | F/alerts | Filtered persisted alerts |
| GET | F/alerts/{alert_id} | Alert detail |
| POST | F/alerts/{alert_id}/actions | acknowledge/assign/resolve/dismiss with version and note |
| POST | F/assistant/messages | Authorized read-only text assistance, optional profile_id |
| POST | /demo/sessions | Authenticated isolated synthetic session creation |
| POST | /demo/sessions/{session_id}/simulate | Submit named fictional scenario through normal engine |
| POST | /demo/sessions/{session_id}/reset | Only that session's synthetic data |
| GET | F/export | Authorized export if implemented |
| POST | F/deletion-requests | Authorized data deletion request |

Cognito owns authentication, registration, recovery and tokens. Do not duplicate password storage/REST password endpoints in FastAPI. Frontend uses Cognito SDK/auth flow; local development adapter only. /health is public minimal state; all other application routes authorized. No GET side effects. Demo link/participants are authorized; demo cannot mutate live family records. No raw JWTs in logs.

### Example observation payload
```json
{"observation_type":"activity_steps","value":800,"unit":"steps","occurred_at":"2026-12-18T12:30:00Z","source":"simulated"}
```
Backend adds ID, validated family/profile/actor and timestamp, returns canonical object. Allowed observation types (P0): activity_steps, check_in, feeding_ml where appropriate, feeding_event, sleep_minutes, diaper_change, caregiver_note. Validate type/unit/value combinations, reject inappropriate profile types; freeform notes limited in length. Do not ask for feeding volume if not known. Medication confirmation comes via scheduled task, not arbitrary dose calculations.

### Example alert response (fictional)
```json
{
  "alert_id":"demo-alert-1",
  "family_id":"demo-family-1",
  "profile_id":"demo-sunita",
  "type":"context_follow_up",
  "priority":"follow_up",
  "status":"new",
  "reasons":[
    {"code":"LOW_RECORDED_ACTIVITY","message":"Recorded activity is lower than the personal baseline.","evidence_ids":["obs-1"]},
    {"code":"CHECK_IN_NOT_RECORDED","message":"The expected check-in has not been recorded.","evidence_ids":["task-1"]},
    {"code":"CONFIGURED_INDOOR_THRESHOLD","message":"A simulated indoor reading crossed a configured demo threshold.","evidence_ids":["reading-1"]}
  ],
  "suggested_action":"Contact Sunita or the assigned caregiver to check in.",
  "assigned_user_id":null,
  "created_at":"2026-12-18T12:31:00Z",
  "version":1
}
```
Action body: {"action":"acknowledge","expected_version":1,"note":"I will call her."}. Assign requires assigned_user_id and permission; resolve/dismiss requires note and expected version. Reject invalid transitions. Acknowledge/assign may escalate if unresolved within configured grace; never imply medical urgency based on score.

Assistant request {"profile_id":"demo-sunita","message":"What is her next activity?","language":"en"}. Response {"answer":"...","source":"bedrock","references":[{"type":"task","id":"..."}],"limitations":[]}. Source local_fallback only if transparently presented; if no authorized information, report unavailable, never invent. Scope model context to selected family/profile and permission; never give model unrestricted database access.

## 10. Intelligence and safety specifications

SilentSense deterministic engine v1:
- Validate observations, timestamp, source, scope and data completeness. Compare like with like: same metric, unit, equivalent day/time window; no partial-day vs completed-day comparisons.
- Use configurable recent historical windows (proposed 14 complete comparable days; minimum 7 valid prior records) excluding current observation and future data. Median baseline, MAD robust spread, reasonable metric-specific floor for zero MAD. Threshold values are demo/configurable, not medical standards. Insufficient history => display 'learning baseline', no deviation alert solely from lack of data.
- Missed schedule is unconfirmed after grace period, not assumed non-adherence. Cold/stale environment reading is separately labelled; no extrapolation of indoor temp from outdoor forecast.
- Group relevant flags by family/profile/window; use deterministic evidence IDs, versioned rules and dedupe key. Priority represents follow-up workflow only. Human reviews actual records. Acknowledgement does not automatically resolve. Prefer in-app alert as durable truth; external message contains minimal information, links to authenticated view.
- Generate seeded synthetic data (normal, missing, unusual routine and cold context) with separate time-ordered evaluation scenarios. Report actual precision, recall, F1, false alerts and latency only after tests; no clinical validity claims. Optional offline Isolation Forest compared to baseline; not needed in Lambda or the demo.

Bedrock:
- Verify model access/region and request limits early. Use Converse + configured guardrail where available; guardrails alone are not sufficient.
- API retrieves authorized minimal records, removes unnecessary identifiers, treats notes and prompt as untrusted, uses read-only tools/structured facts. Assistant cannot write/schedule/contact or run commands without separately designed confirmation (P0 read-only).
- Validate/limit response, avoid diagnostic claims, invented records, personal treatment/dose changes, unsafe weather/feeding recommendations. Missing data => honest no information. If high-risk health question, avoid diagnosis and direct to human care/appropriate urgent help. Fail closed on invalid output, timeout or blocked request; no pretend AI success.
- Test cross-family prompt injection, attempts to reveal secret keys, prompt instructions inside notes, dosage or diagnosis requests, missing routine, model unavailable. Do not send real sensitive data to Bedrock for hackathon.

## 11. Planned repository layout and ownership

Create only needed files phase by phase. Root/docs/contracts and .github are jointly reviewed; Niki merges. Do not generate AGENTS files or unrelated boilerplate. A root roadmap is this shared document, not a second divergent spec.

```text
kushal/
├── frontend/                        # Niki
│   ├── public/
│   ├── src/
│   │   ├── assets/
│   │   ├── components/{layout,common,care,alerts,charts,environment,assistant}/
│   │   ├── pages/                   # routes in section 7
│   │   ├── routes/
│   │   ├── hooks/
│   │   ├── contexts/
│   │   ├── services/{api,auth,care,alerts,environment,assistant,mock}.ts
│   │   ├── types/
│   │   ├── utils/
│   │   ├── styles/
│   │   ├── App.tsx
│   │   └── main.tsx
│   ├── tests/
│   ├── package.json / package-lock.json
│   ├── vite.config.ts / tsconfig.json
│   ├── index.html
│   └── .env.example
├── backend/                         # Nilesh
│   ├── app/
│   │   ├── main.py / config.py / schemas.py
│   │   ├── api/{me,families,profiles,routines,tasks,observations,environment,insights,alerts,assistant,demo}.py
│   │   ├── core/{security,permissions,exceptions}.py
│   │   ├── repositories/{base,sqlite,dynamodb}.py
│   │   ├── services/{care,weather,notifications,assistant}.py
│   │   ├── intelligence/{baselines,anomaly,context,explanations}.py
│   │   └── jobs/scheduled_checks.py
│   ├── tests/
│   ├── scripts/seed_demo.py
│   ├── requirements.txt / requirements-dev.txt
│   └── .env.example
├── infrastructure/                  # Nilesh
│   ├── template.yaml                # SAM
│   └── samconfig.example.toml
├── docs/                            # joint by PR
│   ├── roadmap.md
│   ├── openapi.yaml
│   ├── architecture.md
│   ├── deployment.md
│   ├── evaluation.md
│   ├── demo-script.md
│   └── attribution.md
├── .github/workflows/ci.yml
├── amplify.yml                      # Niki; root monorepo appRoot frontend
├── .gitignore
└── README.md
```

Optional later: backend/ml experiment, backend/iot simulator. Do not add optional folders until needed. For Python packages add __init__.py where required. Never commit .env, credential files, tokens, SQLite files, .venv, node_modules, dist, .aws-sam, private sensor keys or genuine medical records. .env.example lists variable names but no secrets. Document dependencies/license and lockfiles.

## 12. GitHub setup and parallel collaboration

Do not run until jointly approved. Niki creates one repository 'kushal' in GitHub, initializes an event-dated README/.gitignore, invites Nilesh, confirms accepted invitation, prepares shared contract docs and pushes main. Keep private during active development if desired, sanitize before making public for submission. If branch protection is supported on current plan, require PR and CI; otherwise use manual policy. Never share GitHub account. Do not have two separate repositories or copy code in ZIPs.

Both clone the same real repository URL (substitute actual owner):
```bash
git clone https://github.com/<owner>/kushal.git
cd kushal
git switch main
git pull --ff-only origin main
```
Niki: git switch -c feature/frontend ; Nilesh: git switch -c feature/backend. Each pushes their own branch after reviewing changes. At checkpoints: git status, git diff, git add explicit paths, git commit -m "feat: ...", git push -u origin <branch> (first push). Open PR to main, teammate reviews; Niki merges after tests. Do not push directly to main or force push. After each merged shared milestone, on feature branch run git fetch origin then git merge origin/main, resolve intentionally and re-test. For shared API changes first open docs PR with reason, migration, affected UI; agree and merge before parallel code changes. Never regenerate unrelated files; no automated commit/push/deploy without approval. File ownership exception: Niki owns root amplify.yml, Nilesh owns infrastructure/; docs/ jointly via PR.

## 13. Environment and first setup (after approval)

On both computers check git --version, node --version, npm --version, python3 --version; backend additionally aws --version and sam --version. Install compatible current versions as needed; Niki needs Node and Git, Nilesh Python and Git plus AWS CLI/SAM; both benefit from both toolchains. Use VS Code. Do not share AWS secret keys. Use authorized credential method with temporary role/session if possible. AWS account/region not assumed.

Niki from repo root: scaffold Vite React+TS in empty frontend/ (verify scaffold and compatible Tailwind current installation instructions), install dependencies, configure router and API adapter. Once files exist run cd frontend, npm ci (or npm install first to generate lockfile), npm run dev, npm run build and npm test after scripts are defined.

Nilesh: cd backend; python3 -m venv .venv; source .venv/bin/activate (macOS/Linux; Windows PowerShell uses .venv\Scripts\Activate.ps1); python -m pip install -r requirements.txt after creating the file; python -m uvicorn app.main:app --reload --port 8000; python -m pytest after tests exist. Verify GET /api/v1/health and /docs in local mode.

Configuration interface proposal:
Frontend: VITE_API_BASE_URL, VITE_USE_MOCKS (local only), VITE_COGNITO_REGION, VITE_COGNITO_USER_POOL_ID, VITE_COGNITO_CLIENT_ID, VITE_COGNITO_DOMAIN when managed login; callback/logout URLs configured per environment. Never place API secret or AWS keys in VITE_ variables.
Backend: APP_ENV, DATA_BACKEND, SQLITE_PATH, DYNAMODB_TABLE, ALLOWED_ORIGINS, COGNITO_ISSUER, COGNITO_CLIENT_ID, BEDROCK_MODEL_ID, BEDROCK_REGION, BEDROCK_GUARDRAIL_ID/VERSION, optional WEATHER_API_KEY, SNS_TOPIC_ARN, DEMO_ENABLED. Actual values in secret/config mechanism, not tracked. Fail safe if cloud settings missing. AWS credentials supplied by execution role on Lambda.

## 14. Dependency-ordered team implementation and schedule

Time is tight (17 Dec evening IST). The four-day event is already underway. Build vertical slices and integrate every milestone. Cut optional scope before dropping security or demo reliability.

| Phase | Niki: frontend/repo | Nilesh: backend/AI/cloud | Shared gate |
|---|---|---|---|
| 0 — 17 Dec evening, 1–2h | Repo, collaborator, scaffold, theme, routes; write shared docs PR | Confirm AWS access/billing/model spike, scaffold, health route, schema draft | Approved roadmap + v1 contract + both branches; local /health |
| 1 — 17/18 Dec | Auth/onboarding and sample dashboard; typed mock adapter | Cognito config/permission adapter, SQLite, families/memberships/profiles | Authorized accounts; API integration with real data as soon as ready |
| 2 — 18 Dec morning | Family circle, profile pages, elderly + baby logs, task reminders | Routines, occurrence generation, observations, timeline, validation, audit | One profile and one logged routine visible across sessions |
| 3 — 18 Dec afternoon | Winter dashboard, charts, alert UI, evidence labels | Baselines/MAD, missing-data rules, manual environment, weather integration if verified, grouping/dedupe | Fictional deviation makes real stored alert; no cross-family leak |
| 4 — 18 Dec evening | Acknowledge/assign/resolve, assistant interface, demo lab | Alert transitions, synthetic session/reset, Bedrock test & fallback, scheduled reminder job | Real demo loop; assistant grounded; duplicate retry handled |
| 5 — 19 Dec morning | Switch to actual API and auth, fix mobile, Amplify config | SAM build/deploy, DDB, Cognito, API Gateway + Lambda, schedule, SNS if configured | Live front/back, authorized access; no mock mode in production |
| 6 — 19 Dec afternoon/evening | Usability polish, loading/errors, Playwright smoke flows | Security, edge cases, integration tests, log redaction, metrics, cost checks | Two devices/accounts verify cloud workflow; feature freeze by evening |
| 7 — 20 Dec | README, screenshots, recording/editing, share links | Architecture, deployment/evaluation evidence, AWS console proof, cleanup plan | Submission checklist and one team submission by 9 PM IST target |

Morning first if work starts late: phase 0 + auth/profile vertical slice, not eight UI screens. If blocked by AWS model access, don't wait: use deterministic assistant fallback with label. No real data if production auth is incomplete; deploy only isolated synthetic mode after appropriate access checks. If notifications fail, keep in-app alert working and disclose. If weather provider fails, labelled manual/synthetic readings and explicit unavailable status. If time runs out, finish P0 screens rather than extra animations, voice, IoT, file storage, advanced ML or more services.

### Niki file-by-file order
F01 shared README/.gitignore/contract PR (team reviews); F02 app scaffold and dependencies; F03 global design tokens; F04 primitives; F05 types/mock fixture/API transport; F06 route guards and auth context/SDK; F07 landing; F08 login/register; F09 onboarding; F10 layout/sidebar; F11 dashboard; F12 elderly care; F13 baby care; F14 routine/task forms; F15 winter/environment; F16 insights; F17 family profiles/memberships; F18 alert center; F19 assistant; F20 demo lab; F21 settings consent/accessibility; F22 API hookup and tests; F23 amplify.yml/root config PR; F24 README/video materials. Implement one working file at a time within these batches, with explicit changes if an earlier file needs updates. Reuse components rather than duplicate.

### Nilesh file-by-file order
B01 environment example + pinned dependencies; B02 config, core errors, main and health; B03 common schemas and OpenAPI review; B04 repo interface + SQLite; B05 security and permissions; B06 membership/family/profile services and routes; B07 routines and occurrence service; B08 observations/timeline; B09 baseline/anomaly algorithms + fixtures/tests; B10 environment provider/manual input; B11 context fusion and explanations; B12 persisted alerts/idempotent transitions; B13 scheduled checks + notifications; B14 grounded Bedrock assistant + tests; B15 isolated demo API; B16 DynamoDB adapter; B17 SAM template + authorized configuration; B18 cloud smoke tests, metrics and docs. Spike deployment early before all modules complete. Implement one file at a time, and stop for approval per existing development process.

### Integration checkpoints (never defer to last day)
A: types and mock fixture match actual OpenAPI; endpoint /health reachable.
B: create family/profile and persist observation; unauthorized request rejected.
C: schedule + observation -> alert with exact evidence -> ACK/resolve on second session; retry does not duplicate.
D: assistant reads only permitted data, fallback labelled; deployed workflow proves actual AWS resources used.
E: signed-out link tests, no secrets, tests and docs accurate, video recorded before freeze.

## 15. Testing & release readiness

Backend pytest: schema validation, invalid/missing token, expired token, two isolated families, revoked consent/membership, wrong profile role, no future data in baseline, cold-start, missing vs zero, zero MAD, stale readings, duplicate keys/conditional state, reminder timezone/grace, concurrent completion, alert workflow, demo reset isolation, notification suppression, AI safety prompt injection and model timeout. Frontend tests: loading/error, auth protection, screen reader/keyboard labels, mobile, date/timezone formatting, no cross-user cached data (invalidate on logout/family switch), mock off on cloud. E2E: two browser contexts, real login, profile/routine/log, simulated scenario, acknowledgement, resolve, refreshed shared timeline, reset, cloud network failure. Integration: CI runs frontend build/tests + backend tests; no AWS secrets necessary for normal CI. Record actual commands/results and screenshots. Don't publish invented latency/model metrics.

Minimum go/no-go before demo: all P0 critical path works on cloud; authenticated tenant isolation tested; clear demo labels; no unverified health predictions; all external integrations truthful; no secrets in git history; visible attribution; video under 3 min. Production go/no-go is more demanding: security and abuse review, user consent/guardian verification, privacy/legal assessment for target region, data retention/export/deletion and backup/restore tests, monitoring and support, notification reliability, usability studies; use synthetic data until these are satisfied. No claim of regulatory or medical compliance based on architecture alone.

## 16. Cloud deployment handoff

Nilesh: verify account/region and spending policy; IAM roles; SAM validate/build and deploy after approval; configure data table/indexes, Cognito app, API Gateway authorizer, Lambda env/permissions, scheduler role, CloudWatch retention, optional SNS destination consent and delivery checks, Bedrock access. Provide Niki only public API URL and public Cognito settings. Document outputs, not secrets. Niki: configure Amplify connected repo and appRoot frontend, build via npm ci + npm run build, dist artifact, SPA rewrite fallback to index.html without breaking assets. Add deployed callback/logout URL and allowed HTTPS origin to backend/Cognito. Confirm browser login -> query -> mutation -> refresh. Configure monitoring, bounded budgets/quotas where supported, avoid sensitive log data. Track costs; delete unused resources after event only after approval and preserving needed demo evidence. Cloud configuration is not actually provisioned by this plan.

## 17. Demo and submission

Fictional users: Rahul, a remote working professional; Sunita, elderly mother; Aarav, infant; Meera, authorized caregiver. Niki runs Rahul's view, Nilesh runs Meera's view (or vice versa). Seed comparable historical records. Demo scenario intentionally simulated and labelled. Record only fictional data and redact AWS account identifiers/credentials.

- 0:00–0:20 problem + winter relevance
- 0:20–0:40 family dashboard and real authentication
- 0:40–1:10 log baby/elder routine, manual simulated winter conditions
- 1:10–1:45 actual engine alert with evidence and missing-record distinction
- 1:45–2:10 second authorized device acknowledges and resolves after follow-up
- 2:10–2:30 grounded assistant (only if working)
- 2:30–2:48 AWS proof, live deployed app, safe logs or resources without credentials
- 2:48–2:55 honest result/limitations and closing: “Technology should make human care more connected, not replace it.”

README: logo/title, problem, impact, working features (mark limitations), screenshots, architecture, API docs, technology stack, install/config/run, fictional demo, test/evaluation results, deployment, privacy/safety, contributors, licenses, AI tool disclosure, actual deployment and video URL. Writeup highlights why winter and why AWS. Public repo sanitization includes git history and fixtures. Check YouTube unlisted/public link signed out, verify duration and submission form. Both review; captain submits once. No fabricated outcomes.

## 18. Copyable handoff instructions for the separate Codex chats

### Niki's Codex
You are implementing Kushal as Niki Kumari, team leader/frontend developer/repository manager. Read the approved Kushal Master Roadmap and shared docs/openapi.yaml before coding. Work only in frontend/, root amplify.yml, and reviewed shared docs/repo setup; branch feature/frontend. Start with Phase 0, wait for approval before repo actions or changes. Build accessible React/TypeScript/Vite/Tailwind UI against the exact API contract using explicit typed mock mode locally, switch to actual authenticated API early. Do not edit backend/ or infrastructure/. Ask Nilesh to make backend changes through contract PR. Give one file at a time: number, path, objective, complete code, dependencies, save/run/verify instructions, expected result, commit suggestion. If workspace is accessible, edit only authorized path; no unrelated agent files. Stop after each file until 'next'. At phase gates run real tests, report actual results, then recommend commit/PR. Do not commit/push/deploy or spend without approval. Keep all demo data fictional.

### Nilesh's Codex
You are implementing Kushal as Nilesh Kumar, backend/AI/cloud developer. Read the approved Kushal Master Roadmap and shared docs/openapi.yaml before coding. Work only in backend/ and infrastructure/; branch feature/backend. Coordinate shared docs through PR; do not edit frontend/. Begin Phase 0: FastAPI local health, frozen data/API contract and AWS account/model feasibility check. Implement server-side tenant and profile authorization, SQLite + DynamoDB adapters, deterministic personalized routine analysis, alert workflows, scheduled checks, grounded read-only Bedrock assistance and SAM deployment. Never invent clinical claims, auto-prescribe, or collect genuine medical records. File-by-file instructions: number, exact path, purpose, complete code, dependencies, save/run/test/expected output and commit suggestion. Stop after each file until 'next'. No additional agent config, no unapproved commit/push/deploy/spending; no credentials in repo/chat. Run real tests and report actual results at phase gates. Give Niki public config and exact API examples; resolve API changes by joint approval first.

### Shared progress check-in format
Date/time (IST):
Member / branch / commit:
Completed:
Actual tests and results:
API changes (none or linked PR):
Integration status:
Blockers/risks:
Next file/phase:
Approval needed:

## 19. Decisions to approve before implementation

- Proposed tagline, visual palette and spelling Kushal.
- One repository named kushal; Niki's GitHub account as owner; confirm actual repo URL and collaborator invitation.
- One AWS account/region with independent authorized access; check service access/model, billing/credits, approved spend.
- API v1 paths, schemas, access roles, two data adapters and explicit mock rules.
- P0 scope with Bedrock early spike, real cloud demo and optional SNS/S3/voice/IoT. Full genuine-user deployment is NOT a four-day promise.
- Internal 20 Dec 9 PM IST submission target; prioritization if resources are unavailable.

**Current status: planning only. No repository, code, cloud resources or tests have been created/executed. Begin implementation in separate chats only after both agree on this roadmap.**
