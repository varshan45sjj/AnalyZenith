"""Verify the finance write endpoints added for the 4-page consistency update.

Creates a throwaway project + budget, exercises POST /api/expenses/ and
POST /api/extra-funds/ (create, approve, reject), then deletes every row it
made so the database is left exactly as it was.

Run: python scripts/verify_finance_api.py
"""
import os
import sys
from datetime import date

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from django.test import Client  # noqa: E402

from accounts.models import Department, User  # noqa: E402
from finance.models import Budget, Expense, ExtraFundsRequest  # noqa: E402
from projects.models import Project  # noqa: E402

results = []


def check(label, ok, detail=''):
    results.append(ok)
    print(f'  [{"OK " if ok else "FAIL"}] {label}{(" -> " + str(detail)) if detail else ""}')


print('-- finance write endpoints ------------------------------------------')
c = Client()

r = c.post('/api/auth/login/',
           data='{"email":"rajeshwari.iyer@analyzenith.com","password":"Admin@1234"}',
           content_type='application/json', HTTP_HOST='127.0.0.1')
admin = {'Authorization': f'Token {r.json()["token"]}', 'Host': '127.0.0.1'}

# Employee token (for the 403 gate)
r = c.post('/api/auth/login/',
           data='{"email":"karthik.rajan@analyzenith.com","password":"Emp@1234"}',
           content_type='application/json', HTTP_HOST='127.0.0.1')
emp = {'Authorization': f'Token {r.json()["token"]}', 'Host': '127.0.0.1'}

project = budget = dept = None
try:
    admin_user = User.objects.get(email='rajeshwari.iyer@analyzenith.com')
    client_user = User.objects.get(email='david.chen@acmecorp.com')
    dept = Department.objects.filter(code='ENG').first() or Department.objects.first()

    project = Project.objects.create(
        name='__verify_finance_tmp__',
        methodology='Agile',
        start_date=date.today(),
        target_end_date=date.today(),
        client=client_user,
        manager=admin_user,
    )
    budget = Budget.objects.create(project=project, total_amount=10000, status='Draft')

    # 1. GET /api/expense-list is project scoped
    r = c.get(f'/api/budgets/?project={project.id}', headers=admin, HTTP_HOST='127.0.0.1')
    rows = r.json()
    check('GET /budgets/?project= returns the budget',
          r.status_code == 200 and len(rows) == 1, f'{r.status_code} rows={len(rows)}')

    # 2. POST /api/expenses/ (Admin allowed)
    r = c.post('/api/expenses/',
               data=('{"budget":"%s","department":"%s","category":"Infrastructure",'
                     '"amount":"1500.00","description":"Temp verify expense",'
                     '"incurred_date":"%s"}' % (budget.id, dept.id, date.today().isoformat())),
               content_type='application/json', headers=admin, HTTP_HOST='127.0.0.1')
    body = r.json()
    expense_id = body.get('id')
    check('POST /expenses/ creates an expense', r.status_code == 201, f'{r.status_code} {body if r.status_code != 201 else expense_id}')

    budget.refresh_from_db()
    check('budget.spent_amount incremented to 1500',
          float(budget.spent_amount) == 1500.0, budget.spent_amount)

    # 3. expense appears nested on the budget + in /api/expenses/
    r = c.get(f'/api/budgets/?project={project.id}', headers=admin, HTTP_HOST='127.0.0.1')
    nested = r.json()[0].get('expenses', [])
    check('budget nests the new expense', len(nested) == 1, len(nested))
    r = c.get('/api/expenses/', headers=admin, HTTP_HOST='127.0.0.1')
    check('GET /expenses/ lists it', r.status_code == 200 and len(r.json()) >= 1, r.status_code)

    # 4. Employee must be blocked from logging an expense
    r = c.post('/api/expenses/',
               data=('{"budget":"%s","category":"Other","amount":"10.00",'
                     '"description":"nope","incurred_date":"%s"}'
                     % (budget.id, date.today().isoformat())),
               content_type='application/json', headers=emp, HTTP_HOST='127.0.0.1')
    check('POST /expenses/ as Employee -> 403', r.status_code == 403, r.status_code)

    # 5. POST /api/extra-funds/ (request then approve)
    r = c.post('/api/extra-funds/',
               data=('{"budget":"%s","department":"%s","requested_amount":"2500.00",'
                     '"justification":"Temp verify request"}' % (budget.id, dept.id)),
               content_type='application/json', headers=admin, HTTP_HOST='127.0.0.1')
    body = r.json()
    req_id = body.get('id')
    check('POST /extra-funds/ creates a Pending request',
          r.status_code == 201 and body.get('status') == 'Pending',
          f'{r.status_code} {body.get("status") if r.status_code == 201 else body}')

    r = c.post(f'/api/extra-funds/{req_id}/approve/', data='{}',
               content_type='application/json', headers=admin, HTTP_HOST='127.0.0.1')
    budget.refresh_from_db()
    check('approve -> 200 and budget raised to 12500',
          r.status_code == 200 and float(budget.total_amount) == 12500.0,
          f'{r.status_code} total={budget.total_amount}')

    # 6. double-approve must be rejected
    r = c.post(f'/api/extra-funds/{req_id}/approve/', data='{}',
               content_type='application/json', headers=admin, HTTP_HOST='127.0.0.1')
    check('second approve -> 400 (already decided)', r.status_code == 400, r.status_code)

    # 7. Employee cannot approve
    r = c.post('/api/extra-funds/{0}/reject/'.format(req_id), data='{}',
               content_type='application/json', headers=emp, HTTP_HOST='127.0.0.1')
    check('Employee approve/reject -> 403', r.status_code == 403, r.status_code)

finally:
    # ── leave the database exactly as we found it ────────────────────────
    if project is not None:
        Expense.objects.filter(budget__project=project).delete()
        ExtraFundsRequest.objects.filter(budget__project=project).delete()
        Budget.objects.filter(project=project).delete()
        project.delete()
    leftover = (Project.objects.filter(name='__verify_finance_tmp__').count(),
                Budget.objects.count(), Expense.objects.count(),
                ExtraFundsRequest.objects.count())
    print(f'  cleanup: projects={leftover[0]} budgets={leftover[1]} '
          f'expenses={leftover[2]} requests={leftover[3]}')

print('VERIFY DONE' if all(results) else 'VERIFY FAILED')
sys.exit(0 if all(results) else 1)
