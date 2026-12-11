"""Verify the four new persistence gaps: task attachments, execution
checklist, task dependencies and project document uploads.

Run: python scripts/verify_attachments_api.py

Creates one throwaway project + two tasks, exercises every new route through
the Django test client, then deletes everything it made so the database is
left exactly as it was found.
"""
import os
import sys

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from datetime import date, timedelta  # noqa: E402

from django.core.files.uploadedfile import SimpleUploadedFile  # noqa: E402
from django.test import Client  # noqa: E402

from accounts.models import User  # noqa: E402
from projects.models import Project, ProjectDocument  # noqa: E402
from tasks.models import Task, TaskAttachment, TaskDependency  # noqa: E402

c = Client()
FAILURES = []

# Baseline — the script only has to put back what it found.
BASE = {
    'proj': Project.objects.count(),
    'task': Task.objects.count(),
    'att': TaskAttachment.objects.count(),
    'dep': TaskDependency.objects.count(),
    'doc': ProjectDocument.objects.count(),
}

def check(label, ok, extra=''):
    if not ok:
        FAILURES.append(label)
    tail = f' — {extra}' if extra != '' else ''
    print(f'  [{"OK " if ok else "FAIL"}] {label}{tail}')


def login(email, password):
    r = c.post('/api/auth/login/',
               data=f'{{"email":"{email}","password":"{password}"}}',
               content_type='application/json', HTTP_HOST='127.0.0.1')
    assert r.status_code == 200, r.content
    return {'Authorization': f'Token {r.json()["token"]}', 'Host': '127.0.0.1'}


admin = login('rajeshwari.iyer@analyzenith.com', 'Admin@1234')
emp = login('karthik.rajan@analyzenith.com', 'Emp@1234')
cli = login('david.chen@acmecorp.com', 'Client@1234')

# ── throwaway fixtures ────────────────────────────────────────────────────
proj = Project.objects.create(
    name='Attachment smoke project',
    methodology='Agile',
    client=User.objects.get(email='david.chen@acmecorp.com'),
    manager=User.objects.get(email='rajeshwari.iyer@analyzenith.com'),
    start_date=date.today(),
    target_end_date=date.today() + timedelta(days=7),
)
t1 = Task.objects.create(project=proj, title='First smoke task')
t2 = Task.objects.create(project=proj, title='Second smoke task')
other_proj = Project.objects.create(
    name='Other smoke project',
    methodology='Scrum',
    client=User.objects.get(email='sarah.jenkins@globex.com'),
    manager=User.objects.get(email='arjun.mehta@analyzenith.com'),
    start_date=date.today(),
    target_end_date=date.today() + timedelta(days=7),
)
t3 = Task.objects.create(project=other_proj, title='Foreign task')

# Karthik must own t1/t2 — Employee scope is "tasks assigned to me".
karthik = User.objects.get(email='karthik.rajan@analyzenith.com')
for task in (t1, t2):
    task.assignee = karthik
    task.save(update_fields=['assignee'])

print('-- new routes -----------------------------------------------------')
for path in ('/api/task-attachments/', '/api/task-dependencies/', '/api/project-documents/'):
    r = c.get(path, headers=admin, HTTP_HOST='127.0.0.1')
    check(f'GET {path}', r.status_code == 200 and r.json() == [], r.status_code)

print('-- task checklist (PATCH /api/tasks/<id>/) ------------------------')
r = c.patch(f'/api/tasks/{t1.pk}/',
            data='{"checklist":[{"text":"Draft the spec","done":true},{"text":"Review it","done":false}]}',
            content_type='application/json', headers=emp, HTTP_HOST='127.0.0.1')
body = r.json() if r.status_code == 200 else {}
check('Employee PATCH checklist -> 200', r.status_code == 200, r.status_code)
check('checklist round-trips', body.get('checklist') == [
    {'text': 'Draft the spec', 'done': True},
    {'text': 'Review it', 'done': False},
], body.get('checklist'))

t1.refresh_from_db()
check('checklist persisted in MySQL', len(t1.checklist) == 2, t1.checklist)

r = c.patch(f'/api/tasks/{t1.pk}/',
            data='{"checklist":[{"text":"   "},{"text":"Keep this","done":true}]}',
            content_type='application/json', headers=emp, HTTP_HOST='127.0.0.1')
check('blank steps are dropped', r.json().get('checklist') == [{'text': 'Keep this', 'done': True}],
      r.json().get('checklist'))

r = c.patch(f'/api/tasks/{t1.pk}/',
            data='{"checklist":"nope"}', content_type='application/json',
            headers=emp, HTTP_HOST='127.0.0.1')
check('non-list checklist -> 400', r.status_code == 400, r.status_code)

print('-- task attachments (multipart upload) ----------------------------')
up = SimpleUploadedFile('sprint-notes.txt', b'attachment payload', content_type='text/plain')
r = c.post('/api/task-attachments/', data={'task': str(t1.pk), 'file': up},
           headers=emp, HTTP_HOST='127.0.0.1')
att = r.json() if r.status_code == 201 else {}
check('Employee POST attachment -> 201', r.status_code == 201, r.content[:200])
check('filename + size recorded',
      att.get('original_name') == 'sprint-notes.txt' and att.get('size_bytes') == len(b'attachment payload'),
      att.get('size_bytes'))

r = c.get(f'/api/task-attachments/?task={t1.pk}', headers=emp, HTTP_HOST='127.0.0.1')
check('attachment listed for the task', len(r.json()) == 1, len(r.json()))

file_url = att.get('file') or ''
r = c.get(file_url, HTTP_HOST='127.0.0.1') if '/media/' in file_url else None
check('uploaded bytes served at /media/', r is not None and r.status_code == 200,
      f'{file_url} -> {r.status_code if r is not None else "n/a"}')

r = c.post('/api/task-attachments/', data={'task': str(t1.pk)},
           headers=emp, HTTP_HOST='127.0.0.1')
check('missing file -> 400', r.status_code == 400, r.status_code)

r = c.post('/api/task-attachments/',
           data={'task': str(t1.pk), 'file': SimpleUploadedFile('x.bin', b'x')},
           headers=cli, HTTP_HOST='127.0.0.1')
check('Client upload -> 403', r.status_code == 403, r.status_code)

# david.chen is the client of `proj`, not of `other_proj` — he must not see t3.
r = c.get(f'/api/task-attachments/?task={t3.pk}', headers=cli, HTTP_HOST='127.0.0.1')
check("Client cannot see another client's attachments", r.status_code == 200 and r.json() == [],
      len(r.json()))

print('-- task dependencies ----------------------------------------------')
r = c.post('/api/task-dependencies/',
           data='{"task":"%s","depends_on_task":"%s"}' % (t1.pk, t2.pk),
           content_type='application/json', headers=emp, HTTP_HOST='127.0.0.1')
dep = r.json() if r.status_code == 201 else {}
check('POST dependency -> 201', r.status_code == 201, r.content[:200])
check('blocker code/title resolved',
      dep.get('depends_on_code') == t2.task_code and dep.get('depends_on_title') == 'Second smoke task', dep)

r = c.post('/api/task-dependencies/',
           data='{"task":"%s","depends_on_task":"%s"}' % (t1.pk, t2.pk),
           content_type='application/json', headers=emp, HTTP_HOST='127.0.0.1')
check('duplicate dependency -> 400', r.status_code == 400, r.status_code)

r = c.post('/api/task-dependencies/',
           data='{"task":"%s","depends_on_task":"%s"}' % (t1.pk, t3.pk),
           content_type='application/json', headers=emp, HTTP_HOST='127.0.0.1')
check('cross-project dependency -> 400', r.status_code == 400, r.status_code)

r = c.post('/api/task-dependencies/',
           data='{"task":"%s","depends_on_task":"%s"}' % (t1.pk, t2.pk),
           content_type='application/json', headers=cli, HTTP_HOST='127.0.0.1')
check('Client POST dependency -> 403', r.status_code == 403, r.status_code)

r = c.get(f'/api/task-dependencies/?task={t1.pk}', headers=emp, HTTP_HOST='127.0.0.1')
check('dependency listed for the task', len(r.json()) == 1, r.json())

print('-- project documents (Deliverables) ------------------------------')
up = SimpleUploadedFile('architecture.pdf', b'%PDF-1.4 smoke', content_type='application/pdf')
r = c.post('/api/project-documents/',
           data={'project': str(proj.pk), 'doc_type': 'Architecture', 'file': up},
           headers=admin, HTTP_HOST='127.0.0.1')
doc = r.json() if r.status_code == 201 else {}
check('Admin POST document -> 201', r.status_code == 201, r.content[:300])
check('title defaults to the filename', doc.get('title') == 'architecture.pdf', doc.get('title'))
check('blob_url points at /media/', str(doc.get('blob_url', '')).startswith('/media/'), doc.get('blob_url'))

r = c.get(f'/api/project-documents/?project={proj.pk}', headers=admin, HTTP_HOST='127.0.0.1')
check('document listed for the project', len(r.json()) == 1, r.json())

r = c.post('/api/project-documents/',
           data='{"project":"%s","title":"Master agreement","doc_type":"Contract",'
                '"blob_url":"https://example.com/msa.pdf"}' % proj.pk,
           content_type='application/json', headers=admin, HTTP_HOST='127.0.0.1')
check('link-style document -> 201', r.status_code == 201, r.content[:200])

r = c.post('/api/project-documents/',
           data='{"project":"%s","doc_type":"Contract"}' % proj.pk,
           content_type='application/json', headers=admin, HTTP_HOST='127.0.0.1')
check('neither file nor link -> 400', r.status_code == 400, r.status_code)

r = c.post('/api/project-documents/',
           data='{"project":"%s","doc_type":"Contract","blob_url":"https://x.test/a.pdf"}' % proj.pk,
           content_type='application/json', headers=cli, HTTP_HOST='127.0.0.1')
check('Client POST document -> 403', r.status_code == 403, r.status_code)

r = c.get(f'/api/project-documents/?project={proj.pk}', headers=cli, HTTP_HOST='127.0.0.1')
check("Client reads his own project's documents", r.status_code == 200 and len(r.json()) == 2,
      len(r.json()))
r = c.get(f'/api/project-documents/?project={other_proj.pk}', headers=cli, HTTP_HOST='127.0.0.1')
check("Client cannot read another client's documents", r.status_code == 200 and r.json() == [],
      r.json())

print('-- cleanup --------------------------------------------------------')
# queryset .delete() bypasses the viewsets' perform_destroy, so the stored
# bytes have to be removed explicitly or they are orphaned in MEDIA_ROOT.
from django.core.files.storage import default_storage  # noqa: E402

mine = {'task__project__in': [proj, other_proj]}
n_att = TaskAttachment.objects.filter(**mine).count()
n_doc = ProjectDocument.objects.filter(project__in=[proj, other_proj]).count()
n_dep = TaskDependency.objects.filter(**mine).count()
for att in TaskAttachment.objects.filter(**mine):
    att.file.delete(save=False)
for doc in ProjectDocument.objects.filter(project__in=[proj, other_proj]):
    blob = doc.blob_url or ''
    if blob.startswith('/media/'):
        default_storage.delete(blob[len('/media/'):])
TaskAttachment.objects.filter(**mine).delete()
TaskDependency.objects.filter(**mine).delete()
ProjectDocument.objects.filter(project__in=[proj, other_proj]).delete()
for p in (proj, other_proj):
    p.delete()
check('rows created during the run are gone',
      n_att >= 1 and n_dep >= 1 and n_doc >= 2,
      f'att={n_att} dep={n_dep} doc={n_doc}')
now = {
    'proj': Project.objects.count(),
    'task': Task.objects.count(),
    'att': TaskAttachment.objects.count(),
    'dep': TaskDependency.objects.count(),
    'doc': ProjectDocument.objects.count(),
}
check('database restored to its starting counts', now == BASE, f'{BASE} -> {now}')

if FAILURES:
    print(f'\n{len(FAILURES)} CHECK(S) FAILED: {FAILURES}')
    sys.exit(1)
print('\nVERIFY DONE — all checks passed')
