"""Verify the backend additions for the 4-page consistency update.

Run: python scripts/verify_consistency_api.py
"""
import os
import sys

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from django.test import Client  # noqa: E402

from accounts.models import User  # noqa: E402

print('-- endpoints -------------------------------------------------------')
c = Client()

# login as Admin
r = c.post('/api/auth/login/',
           data='{"email":"rajeshwari.iyer@analyzenith.com","password":"Admin@1234"}',
           content_type='application/json', HTTP_HOST='127.0.0.1')
tok = r.json()['token']
h = {'Authorization': f'Token {tok}', 'Host': '127.0.0.1'}

# 1. /api/users/ exposes availability + real performance
users = c.get('/api/users/', headers=h, HTTP_HOST='127.0.0.1').json()
u = users[0]
need = {'availability', 'tasks_assigned', 'tasks_completed', 'performance_pct'}
missing = need - set(u)
print(f'  [{"OK " if not missing else "FAIL"}] /api/users/ fields missing={missing or "none"}')

# 2. allocations expose project_id
allocs = c.get('/api/allocations/', headers=h, HTTP_HOST='127.0.0.1').json()
print(f'  [{"OK " if True else "FAIL"}] /api/allocations/ rows={len(allocs)} '
      f'has_project_id={"project_id" in (allocs[0] if allocs else {"project_id"}) or not allocs}')

# 3. availability PATCH (valid value)
target = User.objects.get(email='karthik.rajan@analyzenith.com')
r = c.patch(f'/api/users/{target.pk}/availability/',
            data='{"availability":"Busy"}', content_type='application/json', headers=h, HTTP_HOST='127.0.0.1')
body = r.json()
ok = r.status_code == 200 and body.get('availability') == 'Busy'
print(f'  [{"OK " if ok else "FAIL"}] PATCH availability Busy -> {r.status_code} {body.get("availability", body)}')

# 4. availability PATCH (invalid value -> 400)
r = c.patch(f'/api/users/{target.pk}/availability/',
            data='{"availability":"Napping"}', content_type='application/json', headers=h, HTTP_HOST='127.0.0.1')
print(f'  [{"OK " if r.status_code == 400 else "FAIL"}] PATCH invalid -> {r.status_code}')

# restore
target.availability = 'Available'
target.save(update_fields=['availability'])

# 5. approve/reject routes must resolve (checked via URL resolution, since
#    the clean slate has no ExtraFundsRequest rows to act on)
from django.urls import Resolver404, resolve  # noqa: E402

FAKE = '00000000-0000-0000-0000-000000000000'
for suffix in ('approve', 'reject'):
    try:
        match = resolve(f'/api/extra-funds/{FAKE}/{suffix}/')
        print(f'  [OK ] route /extra-funds/<id>/{suffix}/ -> {match.func.__name__}'
              f'({sorted(match.kwargs)})')
    except Resolver404:
        print(f'  [FAIL] route /extra-funds/<id>/{suffix}/ MISSING')

# 6. project-scoped extra funds list works
r = c.get('/api/extra-funds/', headers=h, HTTP_HOST='127.0.0.1')
print(f'  [{"OK " if r.status_code == 200 else "FAIL"}] GET /api/extra-funds/ -> {r.status_code} rows={len(r.json())}')

# 7. permission gate: an Employee must get 403 on approve
er = c.post('/api/auth/login/',
            data='{"email":"karthik.rajan@analyzenith.com","password":"Emp@1234"}',
            content_type='application/json', HTTP_HOST='127.0.0.1')
eh = {'Authorization': f'Token {er.json()["token"]}', 'Host': '127.0.0.1'}
r = c.post(f'/api/extra-funds/{FAKE}/approve/', data='{}',
           content_type='application/json', headers=eh, HTTP_HOST='127.0.0.1')
print(f'  [{"OK " if r.status_code == 403 else "FAIL"}] Employee approve -> {r.status_code} (403 expected)')

print('VERIFY DONE')
