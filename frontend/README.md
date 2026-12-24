# AnalyZenith — Frontend (React + Vite)

Single-page React app for AnalyZenith: data-driven views over the Django DRF API in
`backend/`, with role-based access enforced both in the navigation and in a route guard.

## Stack

- **React 19** + **Vite 8** (dev server on `:5173`)
- **Tailwind CSS 4** (`@tailwindcss/vite`) — utility classes, no component library
- **lucide-react** icons, **chart.js / react-chartjs-2** for reports
- No react-router, no state library: a **custom path router** + one **App context**

## Setup

```bash
cd frontend
npm install
npm run dev        # http://localhost:5173
npm run build      # production build → dist/
```

The API base is hard-wired in `src/api.js`:

```js
const BASE = 'http://127.0.0.1:8000/api';   // backend must be running first
```

## File map

```
frontend/src/
├── main.jsx              # mount + global styles
├── App.jsx               # Workspace: route → page map, RBAC guard, notifications feed,
│                         #   wrapped in <RealtimeSyncProvider>
├── ui.jsx                # AppCtx (useApp): auth, navigation, project scope, toast,
│                         #   updateUser (live avatar/status reflection)
├── realtime.jsx          # RealtimeSyncProvider + useLiveSync (WebSocket live sync, item 7)
├── Avatar.jsx            # shared avatar: profile photo with initials fallback (item 6)
├── chrome.jsx            # TopBar (access chip, bell, avatar profile menu), Sidebar, Modals
├── access.js             # ACCESS_MATRIX (module × role), hasAccess/accessLevel, adminTabs
├── api.js                # fetch client: token header, ApiError, get/post/patch/delete/upload,
│                         #   media URLs, liveUpdatesUrl()
├── notifications.js      # fetch / mark-read helpers for the poll
├── data.js               # PAGE_TITLES, NAV_ITEMS, ROLES, fmtINR (₹, en-IN)
├── wizard.jsx            # project-creation wizard (client, INR budget, milestones,
│                         #   **requirements file attachments** — multipart, item 5)
└── pages/
    ├── Login.jsx         # sign-in + seeded-accounts table with one-click "Fill"
    ├── Dashboard.jsx     # role-scoped stats from /stats/ + /my-projects/; summary & progress cards tap through to the project page
    ├── ProjectDetails.jsx# project tabs: tasks, milestones, deliverables, team, documents, budget
    │                     #   + requirement-doc download links (item 5)
    ├── TaskDetails.jsx   # comments, activity feed, progress, transfer, completion report
    │                     #   + All-Projects overview sections (item 4) + git commit link
    ├── TeamDetails.jsx   # directory + profile deep link (stored performance/workload %)
    │                     #   + project member cards & progress view (item 3)
    ├── BudgetDetails.jsx # budget, cost history (₹), extra-funds requests, add-budget picker
    │                     #   + per-project budget cards (item 3)
    ├── Reports.jsx       # charts; "Employee performance" tab needs /users/ (staff-only)
    │                     #   + per-project analytics cards (item 3)
    ├── Notifications.jsx # notification center, mark-all-read
    ├── AdminModules.jsx  # admin tabs incl. User Access (search + filters) and audit logs
    └── Settings.jsx      # profile photo, live status, notification preferences, password (item 6)
```

## Routing

Deep links work on refresh (path parser in `ui.jsx`); the sidebar just calls `navigate()`.

| Path | Page |
|---|---|
| `/` , `/dashboard` | Dashboard |
| `/project` | Project Details (active project from the switcher) — with **All Projects** scope it renders the **Overall Project View**: one card per project (name, PM, budget, spent, progress, start/due, given/completed tasks, latest task-activity summary); tap a card to drill in |
| `/tasks` , `/tasks/:id` | **All-Projects overview** (no task selected): filterable sections **Upcoming / In Progress / Blocked / Completed** with search + priority + assignee filters; clicking a card (or a Team/Project link) opens **that** task at `/tasks/:id`, where a compact switcher jumps between tasks |
| `/team` , `/team/:id` | Team list / member profile |
| `/budget` | Budget Details |
| `/reports` | Reports & Analytics |
| `/notifications` | Notifications Center |
| `/admin` , `/admin/user-access` | Admin Modules (User Access tab deep-linkable) |
| `/settings` | Settings (profile photo, live status, notification preferences, change password — every role) |

Unknown or unauthorized paths fall back to the Dashboard — the same mechanism the
Backend's403s rely on (e.g. `/team` for a Client, `/admin` for non-admins).

### Click-through navigation

Rows and cards are real entities — clicking them opens the matching detail page:

- **Notifications**: `link_url` `/tasks/<uuid>` / `/team/<uuid>` deep-link straight to
  that task/profile (`notifications.js` `targetFor()`); plain `/task`, `/project`, … keep
  their page buttons.
- **Reports**: all four report tables (budget → project, project status → project,
  task status → task, employee performance → member).
- **Admin Modules**: User Access + Users table name → profile; audit-log rows → the
  target (user/task/project) when the model is known; department head → profile.
- **Budget**: cost-history row → its project, actor → profile, fund-request project /
  requester → project/profile.
- **Team**: roster cards + allocation rows → member profile, allocation project code →
  Project Details; profile allocation rows → project.
- **Project Details**: team member cards & PM card → profile, Latest Summary task code →
  that task (card click still drills into the project).
- **Task Details**: project breadcrumb → *that* project (sets the switcher scope),
  assignee → profile, dependency rows → the depended-on task.
- **Dashboard / sidebar**: "Open Project" CTA and the Active-Project footer open the
  scoped project (footer disabled when scope is *All Projects*); the create-project
  wizard lands **on the project it just created**.

### Assign Task (Task Details)

The **Assign Task** modal (Admin / Manager / Department Head) POSTs `/api/tasks/` with
`project`, `assignee` and `department` UUIDs plus `priority`, `due_date` and an explicit
`status: 'To Do'`. The assignee picker lists active internal staff only (Clients are
also rejected server-side with 400), and picking someone auto-fills their department.
Every create / reassign / transfer is logged to `tasks_taskactivity` and notifies the
assignee (deep link `/tasks/<id>`); **Transfer Task** notifies the previous and new
holder.

### Team management (Project Details → Assigned Team)

Admin & Manager get **+ Add member** — an inline form with a staff picker (role +
current combined workload shown per option), project role, workload % and allocation
dates. Adding a member whose combined workload passes 100% fires the same warning as
the create wizard; each member card has a **Remove** (confirm dialog; assigned tasks
stay with the person). Buttons are hidden for other roles and the backend re-checks
RBAC on `POST/DELETE /api/allocations/`.

## Project cards (item 3)

Three pages open with a **card row above their existing content**; clicking a card
drills into that project (a `← All projects` button resets the row):

- **Budget** — per project: name, code, budget / spent / remaining ₹ and a utilisation
  bar; selecting one loads that project's cost breakdown below.
- **Reports** — per project: status pill, tasks done/total, completion bar and manager;
  selecting one loads that project's analytics.
- **Team** — per project: **assigned members only** (initials avatar, name, role, live
  status dot — Clients are never listed); expanding a card opens the **Overall Task
  Management & Progress View**: totals, completed vs pending, completion %, workload
  distribution and a task list with clickable employee/task links.

## Task overview & completion report (item 4)

`/tasks` with no id renders the **All-Projects overview** — four filterable sections
(Upcoming, In Progress/Active, Blocked, Completed) with search, priority and assignee
filters. The **Mark as Completed** modal collects the commit SHA, an optional **Git Link
for recent commit** (GitHub/GitLab/Azure DevOps permalink, `http(s)`-validated, sent as
`git_commit_url`) and the report text/file; the Completion Report card then shows the SHA
plus a clickable **View commit** link.

## Requirement documents (item 5)

The create-project wizard posts **FormData** (`multipart/form-data`) with a
`requirements_files` multi-file input (PDF/DOC/DOCX/TXT/…); unsupported types are skipped
with a warning. Project Details lists the stored files as download links on the
`Requirements:` line.

## Settings (item 6)

`Settings.jsx` is available to every role and covers:

- **Profile photo** — upload/remove via `POST/DELETE /api/accounts/me/avatar/`
  (≤ 2 MB); the new image is pushed through `useApp().updateUser()` so the top bar,
  sidebar, Team Details and comments update immediately (initials fallback everywhere
  via the shared `Avatar` component).
- **Live status** — Available / Busy / On Leave / **In Meeting**, optimistic then
  confirmed by `PATCH /api/accounts/me/settings/`.
- **Notifications** — Quiet Hours (enabled + start/end times), Auto-DND while In
  Meeting, and the role-specific event toggles rendered from `event_keys`
  (`[[id, label], …]`); one PATCH saves the block.
- **Change password** — unchanged self-service flow.

## Realtime live sync (item 7)

`realtime.jsx` exports `RealtimeSyncProvider` (wraps the app in `App.jsx`) and the
`useLiveSync(entities, refetch)` hook:

- Opens `ws://…/ws/live-updates/?token=<token>`; **exponential-backoff reconnect**
  (1 s → 30 s) and, while the socket is down, a **silent 25 s polling tick** so pages
  keep refreshing.
- Messages (`<domain>_updated`) trigger an **in-place refetch** — no reload, no lost
  form focus or scroll position.
- Wired into Dashboard, Project/Task/Team/Budget/Reports pages, Notifications and Admin
  Modules; the bell feed in `App.jsx` refreshes on the same events (the 60 s poll
  remains as the fallback).



## RBAC (frontend)

`access.js` mirrors the backend's stored `Role.permissions`:

- `ACCESS_MATRIX[module][role]` → access level string (`Full`, `View`, `No`, `Own Account`, …).
- The **route guard** in `App.jsx` checks `hasAccess(page, role)` on every navigation and
  redirects to Dashboard when the level is `No`.
- The **TopBar chip** shows `Access: <level>` for the current page; the ribbon below it
  is `Name · Role / Module / Access: <level>` only — there is **no `Scope:` chip**
  anywhere (scope is conveyed solely by the switcher itself).
- The **Project Scope switcher** renders only on project-facing pages (Project, Task,
  Team, Budget, Reports). Dashboard, Admin Modules, Settings and Notifications are
  global pages with no selector (`GLOBAL_PAGES` in `data.js`).
- The TopBar shows no page title; the path lives in the access ribbon as clickable
  breadcrumbs: `Dashboard / <Module> / <Project when scoped> / <entity>` (task code /
  member name / sub-tab). Every parent segment navigates back to its level, the last
  segment is the current page. Global pages never show a project segment.
- The **sidebar** hides/locks items per role (e.g. Client never sees Admin).
- `settings` is `Own Account` for **every** role — the Settings page is available to all.
- `adminTabs(role)` filters the tabs inside Admin Modules (e.g. non-admins only see
  read-only department views).

## Auth

- Login → `POST /auth/login/` → DRF token stored in `localStorage`.
- Every request attaches `Authorization: Token …` (`api.js`).
- Session restore: `GET /auth/me/` on boot (`ui.jsx`); logout clears storage + token.
- The login page lists the seeded accounts with **Fill** buttons (demo convenience).

## API client (`api.js`)

- `getRequest / postRequest / patchRequest / deleteRequest` — JSON helpers;
  `uploadRequest` posts `FormData` (avatar, requirements files) without a JSON content type.
- `ApiError` carries `status` and parsed `data`; pages render field errors inline.
- `mediaUrl()` absolutizes attachment/document URLs against the API origin;
  `liveUpdatesUrl()` builds the WebSocket endpoint from the stored token.
- Failures surface as toasts (`useApp().showToast`) or inline error states.

## Notifications polling

`App.jsx` polls `GET /notifications/?mine=true` **every 60,000 ms** and silently updates
the bell badge + center; the interval **pauses while the tab is hidden** and resumes on
focus. Comments/activity on an open task refresh on the same cadence. The realtime feed
(see *Realtime live sync*) refreshes the same state the moment a `<domain>_updated`
message arrives, so the poll only matters while the socket is down.

## Admin → User Access

`UserAccessPanel` (in `AdminModules.jsx`) renders the roster from `/admin/users/` with a
client-side filter bar:

- **Search** — name, email, employee ID, designation (case-insensitive substring)
- **Role / Department** (incl. "No department") / **Status** selects, combinable
- Live `N of M users` counter, one-click **Clear**, friendly no-match empty state
- Inline role/department/designation editing, Add User, role permission editor, all
  admin mutations audit-logged server-side
- **Add User** — Employee ID is optional; blank sends `employee_code: ''` and the
  backend assigns the next flat sequence ID (`EMP-0014`, …); the toast echoes the
  assigned code. Explicit codes still work (duplicates rejected server-side)

## Styling conventions

- White cards on light background; dark chrome `#37353E` (top bar, buttons), accent
  `#715A5A`, body text `#44444E`, hairline borders `#D3DAD9` / `#37353E/15`.
- Rounded (`rounded-xl`/`rounded-2xl`), `text-xs` dense tables, uppercase
  `text-[11px] font-bold tracking-wider` section labels.
- Access-tone chips via `accessTone(level)` (from `access.js`).
- All currency through `fmtINR` → `₹` with `en-IN` locale.

## Checks

```bash
npm run build        # must pass with zero errors
# browser: every page renders for Admin / Employee / Client with zero console errors
```
