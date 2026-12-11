"""List all domain tables in the DB. Run: python manage.py shell < scripts/list_tables.py"""
from django.db import connection

with connection.cursor() as cursor:
    cursor.execute(
        "SELECT name FROM sqlite_master WHERE type='table' "
        "AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'django_%' "
        "AND name NOT LIKE 'auth_%' ORDER BY name"
    )
    tables = [r[0] for r in cursor.fetchall()]

print(f'{len(tables)} domain tables:')
for t in tables:
    print(f'  {t}')
