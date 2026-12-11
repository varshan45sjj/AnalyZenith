"""List all tables in the MySQL az_platform DB. Run: python scripts/list_mysql_tables.py"""
import os
import sys

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from django.db import connection  # noqa: E402

with connection.cursor() as cursor:
    cursor.execute('SHOW TABLES')
    tables = [row[0] for row in cursor.fetchall()]

print(f'{len(tables)} tables in {connection.settings_dict["NAME"]}:')
for t in sorted(tables):
    print(f'  {t}')
