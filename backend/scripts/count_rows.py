"""Row counts for every table in MySQL. Run: python scripts/count_rows.py"""
import os
import sys

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from django.db import connection  # noqa: E402

domain_tables = []
with connection.cursor() as cursor:
    cursor.execute('SHOW TABLES')
    tables = [row[0] for row in cursor.fetchall()]
    for t in sorted(tables):
        cursor.execute(f'SELECT COUNT(*) FROM `{t}`')
        count = cursor.fetchone()[0]
        domain_tables.append((t, count))

total = sum(c for _, c in domain_tables)
print(f'Tables: {len(domain_tables)}, total rows: {total}\n')
for t, c in domain_tables:
    marker = '' if c else '   (empty)'
    print(f'  {t:<40} {c:>6}{marker}')
