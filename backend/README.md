# AnalyZenith — Backend (Django + DRF)

Django/DRF/MySQL backend for the AnalyZenith project-management platform: Identity/RBAC,
Project Hub, Finance & Resources, Execution/QA/Ops, and Notifications/Reports — exposed
as a JSON API consumed by the React SPA in `frontend/`.

## Layout

```
backend/
├── core/            # Django project (settings, urls, wsgi) + ASGI (daphne),
│                    #            Channels: consumers.py / realtime.py (WebSocket live sync)
├── api/             # DRF layer — all viewsets, RBAC guards, auth endpoints
├── accounts/        # Domain A — Role, User (custom), Department, AuditLog,
│                    #            Attendance (accounts_attendance),
│                    #            ClientProfile (accounts_clientprofile),
│                    #            UserPreferences (accounts_userpreferences, item 6),
│                    #            prefs.py — role event catalog + notification gating
├── projects/        # Domain B — Project, ProjectDepartment (M:N), ProjectDocument
│                    #            + signals → stored departments_involved
├── finance/         # Domain C — Budget, DepartmentAllocation, Expense,
│                    #            ExtraFundsRequest, CostHistory (finance_costhistory)
├── resources/       # Domain C — ResourceAllocation + signals → stored workload_pct
├── tasks/           # Domain D — Milestone, Task (self-FK subtasks), TaskDependency,
│                    #            TaskComment, TaskCompletionReport, TaskAttachment,
│                    #            TaskActivity (tasks_taskactivity),
│                    #            MilestoneChangeRequest (tasks_milestonechangerequest)
│                    #            + signals → stored performance_pct
├── development/     # Domain D — DailyUpdate
├── quality/         # Domain D — TestCase, BugReport
├── deployments/     # Domain D — Deployment
├── monitoring/      # Domain D — Incident
├── notifications/   # Domain E — Notification
├── reports/         # Domain E — SavedReport
└── scripts/
    ├── reset_and_seed.py      # clean-slate reset + seed (wipes ALL tables incl. new ones)
    ├── verify_relations.py    # 30-check smoke test over every join in the spec
    ├── setup_mysql.py         # creates DB + app user (needs MYSQL_ROOT_PASSWORD)
    ├── create_admin.py        # creates an admin user (needs ADMIN_PASSWORD)
    └── list_tables.py         # prints all created tables
```

## Setup

> **Use the project venv** — never the system Python. `requirements.txt` pins
> `Django>=4.2,<5.0`; installing packages for other projects into system Python
> repeatedly swapped Django to 6.x and broke this app (`CheckConstraint(check=...)`
> was removed in Django 6).

```powershell
# one-time: create the venv at the repo root (already git-ignored)
cd <repo-root>
python -m venv venv
venv\Scripts\python.exe -m pip install -r backend\requirements.txt mysqlclient==2.2.7

# every session
cd backend
$env:DJANGO_SECRET_KEY = '<generate-a-secret>'
$env:DB_PASSWORD       = '<database-password>'
..\venv\Scripts\python.exe manage.py migrate
..\venv\Scripts\python.exe manage.py runserver 0.0.0.0:8000   # daphne ASGI — HTTP + WebSocket
```

The dev server is **ASGI** (`core/asgi.py`, daphne), so one process serves both the REST
API and the `/ws/live-updates/` WebSocket. `channels` + `channels-redis` are pinned in
`requirements.txt`; when Redis is not reachable the channel layer falls back to
`InMemoryChannelLayer` (single-process only) — see **Realtime** below.

The backend also accepts `DB_NAME`, `DB_HOST`, `DB_PORT`, and `DB_USER`.
`scripts/setup_mysql.py` requires `MYSQL_ROOT_PASSWORD`; `scripts/create_admin.py`
requires `ADMIN_PASSWORD` and accepts an optional `ADMIN_EMAIL`.

Clean-slate reset + reseed (12 seeded accounts, wipes the new tables too).
Accounts are created in list order and receive flat sequence IDs
(`EMP-0001`…`EMP-0012`) — no `LGN-ADM`/`LGN-MGR`/`LGN-CLI` sub-categories:

```powershell
..\venv\Scripts\python.exe scripts\reset_and_seed.py
```

Verify every relation in the spec's join map:

```powershell
Get-Content -Raw scripts\verify_relations.py | ..\venv\Scripts\python.exe manage.py shell
```

## API

Base URL: `http://127.0.0.1:8000/api` — token auth (`Authorization: Token …`).

### Session & self-service

| Method | Path | Notes |
|---|---|---|
| POST | `/auth/login/` | `{email, password}` → `{token, user}` |
| GET | `/auth/me/` | session restore / profile |
| POST | `/auth/logout/` | invalidates the presented token |
| PATCH | `/accounts/me/status/` | self availability flag (`Available` / `Busy` / `On Leave` / `In Meeting`) |
| PATCH | `/accounts/me/password/` | self-service password change (all roles): verifies current password, 8–128 chars, must differ from current; audit-logged; session survives |
| GET/PATCH | `/accounts/me/settings/` | **item 6** — preferences payload: `role`, `availability`, `avatar_url`, `quiet_hours_enabled/start/end`, `dnd_in_meeting`, `event_keys` (`[[id, label], …]` for the caller's role) + `event_preferences`; PATCH persists only catalog keys + quiet-hours/DND/availability |
| POST/DELETE | `/accounts/me/avatar/` | **item 6** — multipart profile image (≤ 2 MB, PNG/JPG/WEBP/GIF/SVG) stored under `media/avatars/`; DELETE falls back to initials |
| GET/POST | `/accounts/me/attendance/` | My Day check-in / check-out |

### Resource routers (DRF ViewSets)

| Group | Endpoints |
|---|---|
| Identity | `/roles/`, `/departments/`, `/users/`, `/team/`, `/clients/`, `/audit-logs/` |
| Admin | `/admin/users/`, `/admin/roles/`, `/users/<id>/employee-id/` |
| Projects | `/projects/` (**multipart/form-data** — see *Requirement documents*), `/my-projects/`, `/project-documents/`, `/stats/` |
| Project sub-resources | `/projects/<id>/milestones/`, `/projects/<id>/deliverables/`, `/projects/<id>/budget/` |
| Finance | `/budgets/` (+`/budgets/<id>/approve/`), `/expenses/`, `/extra-funds/`, `/cost-history/` |
| Resources | `/allocations/` (+ **POST/DELETE** — team management) |
| Tasks | `/tasks/` (+ sub-actions below), `/task-attachments/`, `/task-dependencies/` |
| QA / Ops | `/daily-updates/`, `/test-cases/`, `/bugs/`, `/deployments/`, `/incidents/` |
| Workflow | `/milestones/`, `/milestone-change-requests/`, `/attendance/` |
| Comms | `/notifications/` (+`mark-read`, `mark-all-read`), `/reports/` |

### Task actions

| Method | Path | Notes |
|---|---|---|
| GET/POST | `/tasks/<id>/comments/` | thread |
| GET | `/tasks/<id>/activity/` | full activity feed (`tasks_taskactivity`) |
| GET | `/task-activity/latest/` | newest activity row **per project** in the caller's RBAC scope — powers the Overall Project View cards |
| PATCH | `/tasks/<id>/progress/` | progress %; completing syncs assignee performance |
| PATCH | `/tasks/<id>/due-date/` | due-date change |
| GET | `/tasks/<id>/` | single task incl. `completion_report` (report card survives list refetches) |
| POST | `/tasks/<id>/complete/` | completion report: **text OR file OR both** + valid `git_commit_id` (multipart) and an optional **`git_commit_url`** (must start `http://`/`https://` — GitHub/GitLab/Azure DevOps permalink, shown as a clickable link on the report card) |
| PATCH/POST | `/tasks/<id>/transfer/` | reassign — Admin / Manager / Dept Head only |

## RBAC

Class-level `PERMISSION = [AllowAny]` (SPA sends its own token); **authorization is
enforced inside each view action**, so every route is checked per role regardless of
how it is called. Admin surfaces use `IsAdmin`.

Rules enforced in code:

- `/users/` (internal directory) → **403 for Clients and anonymous callers**; staff-only.
- `/team/` → excludes Clients; an Employee only sees teammates from their own projects.
- `/admin/users/`, `/admin/roles/`, audit surfaces → **Admin only**; all admin changes
  (user create/update/disable, role permission edits, employee-ID changes) are audit-logged.
- Budget: **one budget per project**; create/edit → Admin / Manager / Dept Head
  (**Employee 403**); all money is ₹ INR (`en-IN` formatting client-side).
- Milestones & deliverables: direct edit → Admin / Manager / Dept Head.
  Employee / Team Lead submit a **change request** → notifies PM / Dept Head →
  applied automatically on approval.
- Task transfer → Admin / Manager / Dept Head only.
- Task assignment → `POST /api/tasks/` (Admin / Manager / Dept Head / Team Lead) and
  `PATCH /api/tasks/<id>/transfer/` (Admin / Manager / Dept Head). Assignees must be
  **active internal staff** (Clients → 400); every create / reassign / transfer writes
  a `tasks_taskactivity` row and notifies the new holder with a `/tasks/<id>` deep link.
  Creators always keep read access to tasks they created, even off-scope.
- Project team management → **POST/DELETE `/allocations/`** (add/remove members after
  creation) is **Admin & Manager only**; a Manager is scope-checked to the projects they
  manage or are allocated to (out-of-scope DELETE → 404). Clients can never be added,
  duplicate membership → 400, and `resources/signals.py` refreshes `workload_pct` +
  `departments_involved` on every change.
- Password self-change is open to **every** role (see `/accounts/me/password/`).

## Stored metrics (denormalized, kept in sync by signals)

| Column | Table | Synced by |
|---|---|---|
| `departments_involved` | `projects_project` | `projects/signals.py` (incl. Department-rename rewrite) |
| `performance_pct` (+`tasks_assigned`, `tasks_completed`) | `accounts_user` | `tasks/signals.py` (status/progress changes, assignee pre_save) |
| `workload_pct` | `accounts_user` | `resources/signals.py` (allocation create/edit/delete) |

Serializers read these stored columns directly (no per-request recomputation).
Migrations `accounts/0004` and `projects/0006` backfill existing rows.

## Activity & notifications

- `log_task_activity()` writes an `tasks_taskactivity` row for **every** task action
  (create, status, progress, due-date, transfer, comment, completion, attachment…).
- `notify()` creates in-app notifications (bell + center), `link_url = /tasks/<id>`.
- `log_task_activity()`, `notify()` and `_audit()` are **best-effort** — they can never
  block or fail the main action.

## Requirement documents (item 5)

`POST /api/projects/` accepts **`multipart/form-data`** (the create wizard always sends
FormData). Nested JSON fields are stringified and re-decoded server-side via
`QueryDict.setlist`. Files land in `requirements_files` (multiple allowed, PDF / DOC / DOCX /
TXT / RTF / MD / CSV / XLS(X) / PPT(X) / ODT; `.exe` and other types are skipped with a
warning) and are persisted twice:

- `projects_project.requirements_doc_blob` — the first accepted file (legacy single-doc field), and
- one `projects_projectdocument` row per file with **`doc_type='Requirement'`** under
  `media/project_requirements/<project_id>/`.

`GET /api/projects/` exposes them as `requirement_documents` (title + URL) for the
download links on Project Details.

## Notification preferences (item 6)

`accounts_userpreferences` (1:1 with `accounts.User`) drives **who actually gets
notified**, enforced inside `notify()` via `accounts/prefs.py::should_notify()`:

- **Quiet Hours** (`quiet_hours_enabled`, `quiet_hours_start/end`, window may wrap
  midnight) — non-critical notifications are held outside the window.
- **Auto-DND while In Meeting** (`dnd_in_meeting`, default **on**) — while the user's
  `accounts_user.availability` is `In Meeting`, non-critical notifications are suppressed.
- **Role event toggles** (`event_preferences` JSON) — `ROLE_EVENTS` defines the catalog
  per role (Admin: registrations / access requests / role changes / system alerts /
  account status; Manager: project updates / budget & extra-funds requests / approvals /
  delays / deployments; Dept Head: department task updates / blockers / review requests /
  team updates / alerts; Employee: new assignments / deadline reminders / status changes /
  mentions / testing tasks; Client: milestones / deliverables / approvals / deployments /
  announcements). Missing keys default to **on**; `system_alerts` is always critical and
  bypasses gating.

## Realtime (item 7) — WebSocket live updates

- **Endpoint**: `ws://<host>/ws/live-updates/?token=<DRF token>` (JWT/DRF token from
  login; a bad token is rejected at handshake → HTTP 403 / close 4001).
- **Groups** (joined with strict RBAC in `core/consumers.py`):
  `global_updates`, `user_<id>`, `project_<id>` (only projects in the caller's
  `scoped_projects_for`), `department_<id>`. **Clients join only `user_<id>`** — they
  never receive restricted global/department/project payloads.
- **Emitters**: model signals broadcast through `core/realtime.py::broadcast()` inside
  `transaction.on_commit`, as
  `{type: "<domain>_updated", entity, action, project_id, payload}`.
- **Channel layer**: Redis when `REDIS_URL` is set (`channels_redis`), otherwise
  `InMemoryChannelLayer` (fallback, single process).
- Consumers: `core/consumers.py`, wiring in `core/asgi.py`.

## Key design decisions

- **Custom user model** `accounts.User` (`AUTH_USER_MODEL`), UUID PK, login by `email`,
  `employee_code` unique. Must be set before first migration — already done.
  IDs are drawn from **one flat sequence** `EMP-0001, EMP-0002, …`
  (`accounts.models.next_employee_code()`) — no per-role sub-categories: the seed,
  `POST /admin/users/` (blank/omitted field) and `POST /clients/` all share the same
  pool, assigned max+1 so deleted IDs are never reissued. Manual override stays
  possible via `PATCH /users/<id>/employee-id/` or the inline User Access editor.
- **Circular FK** `Department.head -> User` and `User.department -> Department` resolved
  with a string reference (`'accounts.User'`) inside the same app.
- **Django admin** (`/admin/`) registers the custom `User` with its own `UserAdmin`:
  the stock `BaseUserAdmin.fieldsets/add_fieldsets` reference `username`,
  `first_name`, `last_name` and `date_joined`, which this model does not have —
  inheriting them raises `FieldError` and 500s the change/add forms. The local
  `UserCreationForm(BaseUserCreationForm)` + explicit fieldsets (email/password,
  HR profile, activity, permissions, important dates) keep both forms working.
  `AuditLog` is registered read-only (`has_add_permission=False` → 403 on
  `/admin/accountsauditlog/add/` is by design).
- **on-delete semantics** follow the spec exactly: `PROTECT` for role/user references that
  must never dangle (Role, project client/manager), `SET NULL` for historical actors
  (audit, reporters, approvers), `CASCADE` for owned children (tasks, comments, budget lines).
- **Junction tables** (`ProjectDepartment`) are explicit models with
  `UNIQUE` constraints; `TaskDependency` additionally forbids self-dependency via
  `CheckConstraint` (**note:** `check=` kwarg — stays on Django 4.2; upgrading to 6.x
  requires `condition=`).
- **Dynamic completion**: `projects_project.completion_percentage` is recomputed by
  `tasks/signals.py` on every Task `post_save`/`post_delete`
  (`completed_tasks / total_tasks * 100`).
- **Portability**: `JSONField` → JSONB on PostgreSQL (JSON1 on SQLite), `GenericIPAddressField`
  → INET, `UUIDField` → UUID, `BigAutoField` → BIGSERIAL. Models work on SQLite for local
  dev and on PostgreSQL for production without changes.
- **Indexes** on hot paths: user email, task status/priority/assignee,
  notification `(recipient, is_read)`, audit `(target_model, target_id)`.
- DRF + CORS enabled (Vite dev server on `:5173` is allow-listed).

## Spec → model quick reference

| Spec table | Model |
|---|---|
| `roles_role` | `accounts.Role` |
| `departments_department` | `accounts.Department` |
| `accounts_user` | `accounts.User` |
| `accounts_auditlog` | `accounts.AuditLog` |
| `accounts_userpreferences` | `accounts.UserPreferences` (item 6 — quiet hours, DND, role event toggles) |
| `accounts_attendance` | `accounts.Attendance` |
| `accounts_clientprofile` | `accounts.ClientProfile` |
| `projects_project` | `projects.Project` |
| `projects_projectdepartment` | `projects.ProjectDepartment` |
| `projects_projectdocument` | `projects.ProjectDocument` |
| `finance_budget` | `finance.Budget` |
| `finance_departmentallocation` | `finance.DepartmentAllocation` |
| `finance_expense` | `finance.Expense` |
| `finance_extrafundsrequest` | `finance.ExtraFundsRequest` |
| `finance_costhistory` | `finance.CostHistory` |
| `resources_resourceallocation` | `resources.ResourceAllocation` |
| `tasks_milestone` | `tasks.Milestone` |
| `tasks_milestonechangerequest` | `tasks.MilestoneChangeRequest` |
| `tasks_task` | `tasks.Task` |
| `tasks_taskdependency` | `tasks.TaskDependency` |
| `tasks_taskcomment` | `tasks.TaskComment` |
| `tasks_taskcompletionreport` | `tasks.TaskCompletionReport` |
| `tasks_taskactivity` | `tasks.TaskActivity` |
| `development_dailyupdate` | `development.DailyUpdate` |
| `quality_testcase` | `quality.TestCase` |
| `quality_bugreport` | `quality.BugReport` |
| `deployments_deployment` | `deployments.Deployment` |
| `monitoring_incident` | `monitoring.Incident` |
| `notifications_notification` | `notifications.Notification` |
| `reports_savedreport` | `reports.SavedReport` |

## Checks

```powershell
..\venv\Scripts\python.exe manage.py check          # system check
..\venv\Scripts\python.exe manage.py runserver      # dev server
# ad-hoc full API sweep: 60 endpoint + RBAC assertions (login, CRUD, RBAC matrix,
# progress/transfer/complete, budgets, admin403s, notifications, …)
```
