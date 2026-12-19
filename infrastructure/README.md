# Kushal synthetic demo handoff

This stack is for two preauthorized fictional accounts. No public signup or production onboarding is provided. No live deployment is implied. Nilesh owns the stack. Niki owns the SPA and Amplify configuration. Coordinate the HTTPS origin, callback path and API URL before any deployment.

## Implementation map

All paths are relative to the repository root. The shared API specification remains in `docs/openapi.yaml`.

| Task | File | Responsibility |
| --- | --- | --- |
| B12 | `backend/app/api/alerts.py` | Existing alert routes and response checks |
| B12–B15 | `backend/app/services/care.py` | Alert persistence, permissions, transactional scheduler calls and synthetic coverage |
| B13 | `backend/app/jobs/scheduled_checks.py` | Generate local-day occurrences, evaluate grace, recover interrupted checks and group alerts |
| B13 | `backend/app/services/notifications.py` | Verify recipient eligibility and claim an optional minimal notice once |
| B14 | `backend/app/api/insights.py` | Recompute authorized comparisons using SilentSense |
| B14 | `backend/app/api/assistant.py` | Validate the read-only assistant request and response |
| B14 | `backend/app/services/assistant.py` | Select authorized task facts, bound model output and recheck access before disclosure |
| B15 | `backend/app/api/demo.py` | Require the idempotency header and validate simulation and reset bodies |
| B15 | `backend/app/services/demo.py` | Provision the isolated pair, process synthetic scenarios and protect reset replays |
| B15 | `backend/scripts/seed_demo.py` | Create or preserve an opt-in local session |
| B16 | `backend/app/repositories/dynamodb.py` | Store scoped records, conditional transactions, active memberships and replay outcomes |
| B16–B17 | `backend/app/main.py` | Mount the routers, select the repository and adapt API Gateway events |
| B17 | `backend/app/config.py`, `backend/.env.example` | Validate the demo pair and list safe configuration placeholders |
| B17 | `infrastructure/template.yaml` | Define DynamoDB, Cognito, HTTP API, two Lambda functions, permissions, schedule and log retention |
| B17 | `infrastructure/build.ps1`, `infrastructure/samconfig.example.toml` | Stage runtime files and provide local build and deployment defaults |
| B18 | `backend/scripts/evaluate.py`, `backend/scripts/smoke.py` | Measure synthetic flags and perform opt-in read-only endpoint checks |
| B13–B18 | `backend/tests/conftest.py`, `backend/tests/test_scheduled.py`, `backend/tests/test_assistant.py`, `backend/tests/test_demo.py`, `backend/tests/test_dynamodb.py` | Isolate test databases and exercise the scheduler, assistant, HTTP flow and emulated cloud adapters |

## Local verification on Windows

Run from the repository root in PowerShell. The commands use the backend Python 3.12 virtual environment directly. If it does not exist, create it with `py -3.12 -m venv backend\.venv` and install dependencies with `.\backend\.venv\Scripts\python.exe -m pip install -r backend\requirements-dev.txt`. Verify the environment with `.\backend\.venv\Scripts\python.exe -m pip check`.

```powershell
Set-Location .\backend
.\.venv\Scripts\python.exe -m pytest -q -rs
.\.venv\Scripts\python.exe -m scripts.evaluate
Set-Location ..
```

The normal suite uses temporary SQLite databases, signed local identities, mocked model calls and synthetic records. To include the optional DynamoDB emulator, install `"moto[dynamodb]==5.2.7"` in a separate Python 3.12 test environment alongside `backend/requirements-dev.txt`. Run pytest with that interpreter from `backend`. The adapter tests skip when Moto is unavailable. No AWS credentials are needed.

The evaluation script compares binary deviation flags on 12 time-separated fictional cases. A run produced 5 true positives, 0 false positives and 0 missed flags. Precision, recall and F1 were each 1.000. The median for the anomaly calculation was 0.246 ms in that run. This tiny fixture set measures deterministic regression behavior only. It does not establish clinical validity, live API latency or model performance.

For an optional local SQLite demo, run from `backend` in a dedicated PowerShell session. The seed command writes only to the selected local file and preserves an active demo.

```powershell
$env:DEMO_ENABLED = 'true'
$env:SQLITE_PATH = 'fictional-demo.sqlite3'
.\.venv\Scripts\python.exe -m scripts.seed_demo
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Check `http://127.0.0.1:8000/api/v1/health` for a ready response. The signed development tokens are process-local. A token from another Python process will not work against Uvicorn. Use the two-account integration test in `backend/tests/test_demo.py` for the authenticated local workflow. No public development token endpoint exists.

## Build without deploying

Use SAM CLI and Python 3.12 on PATH. Run from the repository root.

```powershell
.\infrastructure\build.ps1
```

The script stages Python sources and runtime requirements under ignored `infrastructure/.aws-sam/source`, validates the template with lint, then builds both handlers into `.aws-sam/build`. Expect a valid template and a successful build. Review any unexpected staging files manually. Keep .env files, SQLite databases, .venv, AWS credentials, access tokens, samconfig.toml and .aws-sam out of Git.

## Deployment gate

Do not deploy without separate team authorization for the target account, region and cost. Verify the AWS CLI session, billing limits, quotas and availability of Cognito, API Gateway HTTP API, DynamoDB, Lambda and EventBridge. Budget alerts do not cap spend. Review the change set, IAM policies, retention and cleanup plan. Keep actual settings outside version control.

1. Start with demo disabled and Bedrock fields empty. Supply the exact Amplify HTTPS origin without a trailing slash and a unique Cognito domain prefix. The login callback and logout destination both use the origin followed by a slash. The pool is administrator-provisioned.
2. After an authorized initial deployment, provision two separate test users and confirm their Cognito subjects. Bind the owner to Rahul and the caregiver to Meera with DemoOwnerSub and DemoCaregiverSub. Enable DemoEnabled only with the verified pair. Neither becomes a family administrator. Never use the local fictional subject strings in AWS.
3. Only after model access, pricing and safety review, configure the in-region foundation model ID, guardrail ID and published version together. No model is assumed. The assistant supports English check-in confirmation and next-task questions. It restricts model output to verified wording. Missing configuration uses a labelled deterministic summary. Blocked responses and timeouts do not generate fallback answers.
4. The single five-minute schedule runs only when the demo is enabled. In-app alerts persist independently. Demo SNS delivery is suppressed. The template grants no SNS permissions and provisions no topic. A future non-demo integration requires separate approval, an exclusive consented destination, reviewed topic policy and narrowly scoped publisher permission.
5. Hand Niki only ApiBaseUrl, CognitoDomain, CognitoPoolId, CognitoClientId and CognitoRegion. Use authorization code with PKCE, openid scope and access tokens. Never distribute credentials, tokens or private user settings. The corresponding SPA route and origin must be verified together.

## Two-account verification

Use the exact paths under the API base ending in `/api/v1`. Authenticated calls use a Cognito access token. The only public operation is GET /health.

- Rahul creates POST /demo/sessions with a fresh Idempotency-Key and no body. Both users discover the shared revision via GET /me. Use the returned participant IDs for assignment.
- POST /demo/sessions/{session_id}/simulate with a fresh key and `{"scenario":"winter_routine_deviation","expected_revision":1}` for the first revision. Each scenario represents a fixed fictional interval. Run winter soon after session creation so the indoor reading is fresh. Only trusted simulated totals have full two-hour coverage. Manual points alone cannot support a comparison.
- Inspect the family's alerts, profile insights and timeline. Rahul acknowledges, then assigns the alert to Meera. Meera resolves with a note. Each action uses the last returned expected_version and X-Demo-Revision. Refresh both sessions. POST a selected profile and the message “Was the check-in confirmed?” to the family assistant. Display the returned source and limitations.
- With a live session and authorized access, run `.\.venv\Scripts\python.exe -m scripts.smoke` from `backend`. It prompts privately for two short-lived access tokens and checks only readiness, anonymous denial, account separation, profile, alert and timeline reads. Supply only the verified stack API URL. Never put tokens into a command, log or chat.
- Only the owner can reset via POST /demo/sessions/{session_id}/reset with the original expected_revision and a new key. Verify the revision changes, the expiry stays fixed and old writes fail. Refresh /me and discard stale results. Never silently resubmit after a reset.
- Confirm real network failure behavior, cross-family denial, logout cache clearing, mobile browser login, CloudWatch log redaction and scheduler invocation separately before recording a demo. Review the seven-day log retention and resource spend. Cleanup needs explicit authorization.

## Storage and operational limits

The family partition uses typed, revision-scoped records. A transaction checks a family version plus conditional record writes. A separate user partition supports strongly consistent membership lookup. A sparse DueTasks index supplies pending candidates. The service rechecks current scope and consent before mutations. DynamoDB TTL is cleanup only. The small-demo adapter pages queries and filters within a family collection in memory, with a maximum of 100 actions per transaction. It needs a different scaling strategy for larger datasets. Process-local encrypted cursors may require restarting pagination on another Lambda instance.

A new session lasts 24 hours. Simulation and reset preserve expiry. The demo creator replay is retained for 48 hours. The scheduler can revisit unconfirmed events from the last day. Its two-hour window closes at the grace boundary, bounded to 1–120 minutes after due time. Notifications use a single claim and no delivery guarantee. The current provisioned account provider is limited to the fictional pair.

See [DynamoDB transaction permissions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html) and [SAM HTTP API authorization](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-property-httpapi-httpapiauth.html) for the AWS configuration references.
