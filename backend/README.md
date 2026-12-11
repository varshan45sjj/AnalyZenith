# Project Management Platform — Database Layer (Django)

Domain schema for the 5-domain project management platform: Identity/RBAC, Project Hub,
Finance & Resources, Execution/QA/Ops, and Notifications/Reports.

## Layout

```
backend/
├── core/            # Django project (settings, urls, wsgi)
├── accounts/        # Domain A — Role, Department, User (custom), AuditLog
├── projects/        # Domain B — Project, ProjectDepartment (M:N), ProjectDocument
├── finance/         # Domain C — Budget, DepartmentAllocation, Expense, ExtraFundsRequest
├── resources/       # Domain C — ResourceAllocation
├── tasks/           # Domain D — Milestone, Task (self-FK subtasks), TaskDependency,
│                    #            TaskComment, TaskCompletionReport
├── development/     # Domain D — DailyUpdate
├── quality/         # Domain D — TestCase, BugReport
├── deployments/     # Domain D — Deployment
├── monitoring/      # Domain D — Incident
├── notifications/   # Domain E — Notification
├── reports/         # Domain E — SavedReport
└── scripts/
    ├── verify_relations.py   # 30-check smoke test over every join in the spec
    └── list_tables.py        # prints all created tables
```

## Setup

```bash
pip install -r requirements.txt
set DJANGO_SECRET_KEY=<generate-a-secret>
set DB_PASSWORD=<database-password>
python manage.py migrate
python manage.py createsuperuser      # optional, for admin
python manage.py runserver            # http://127.0.0.1:8000
```

The backend also accepts `DB_NAME`, `DB_HOST`, `DB_PORT`, and `DB_USER`.
`scripts/setup_mysql.py` requires `MYSQL_ROOT_PASSWORD`; `scripts/create_admin.py`
requires `ADMIN_PASSWORD` and accepts an optional `ADMIN_EMAIL`.

Verify every relation in the spec's join map:

```bash
Get-Content -Raw scripts\verify_relations.py | python manage.py shell   # PowerShell
python manage.py shell < scripts/verify_relations.py                    # bash
```

## Key design decisions

- **Custom user model** `accounts.User` (`AUTH_USER_MODEL`), UUID PK, login by `email`,
  `employee_code` unique. Must be set before first migration — already done.
- **Circular FK** `Department.head -> User` and `User.department -> Department` resolved
  with a string reference (`'accounts.User'`) inside the same app.
- **on-delete semantics** follow the spec exactly: `PROTECT` for role/user references that
  must never dangle (Role, project client/manager), `SET NULL` for historical actors
  (audit, reporters, approvers), `CASCADE` for owned children (tasks, comments, budget lines).
- **Junction tables** (`ProjectDepartment`) are explicit models with
  `UNIQUE` constraints; `TaskDependency` additionally forbids self-dependency via
  `CheckConstraint`.
- **Dynamic completion**: `projects_project.completion_percentage` is recomputed by
  `tasks/signals.py` on every Task `post_save`/`post_delete`
  (`completed_tasks / total_tasks * 100`).
- **Portability**: `JSONField` → JSONB on PostgreSQL (JSON1 on SQLite), `GenericIPAddressField`
  → INET, `UUIDField` → UUID, `BigAutoField` → BIGSERIAL. Models work on SQLite for local
  dev and on PostgreSQL for production without changes.
- **Indexes** on hot paths: user email, task status/priority/assignee,
  notification `(recipient, is_read)`, audit `(target_model, target_id)`.
- DRF + CORS enabled in settings for the upcoming React frontend
  (Vite dev server on `:5173` is allow-listed).

## Spec → model quick reference

| Spec table | Model |
|---|---|
| `roles_role` | `accounts.Role` |
| `departments_department` | `accounts.Department` |
| `accounts_user` | `accounts.User` |
| `accounts_auditlog` | `accounts.AuditLog` |
| `projects_project` | `projects.Project` |
| `projects_projectdepartment` | `projects.ProjectDepartment` |
| `projects_projectdocument` | `projects.ProjectDocument` |
| `finance_budget` | `finance.Budget` |
| `finance_departmentallocation` | `finance.DepartmentAllocation` |
| `finance_expense` | `finance.Expense` |
| `finance_extrafundsrequest` | `finance.ExtraFundsRequest` |
| `resources_resourceallocation` | `resources.ResourceAllocation` |
| `tasks_milestone` | `tasks.Milestone` |
| `tasks_task` | `tasks.Task` |
| `tasks_taskdependency` | `tasks.TaskDependency` |
| `tasks_taskcomment` | `tasks.TaskComment` |
| `tasks_taskcompletionreport` | `tasks.TaskCompletionReport` |
| `development_dailyupdate` | `development.DailyUpdate` |
| `quality_testcase` | `quality.TestCase` |
| `quality_bugreport` | `quality.BugReport` |
| `deployments_deployment` | `deployments.Deployment` |
| `monitoring_incident` | `monitoring.Incident` |
| `notifications_notification` | `notifications.Notification` |
| `reports_savedreport` | `reports.SavedReport` |
