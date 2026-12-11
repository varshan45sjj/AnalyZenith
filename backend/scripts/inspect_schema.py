"""Dump all model fields and relations (joins) for every installed app.

Run:  python scripts/inspect_schema.py
"""
import os
import sys

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from django.apps import apps  # noqa: E402

for model in sorted(apps.get_models(), key=lambda m: m._meta.label):
    meta = model._meta
    print(f'\n{"=" * 70}')
    print(f'{meta.label}   (table: {meta.db_table})')
    print('=' * 70)

    print('FIELDS:')
    for f in meta.local_fields:
        if f.is_relation:
            onDelete = f.remote_field.on_delete.__name__ if f.remote_field.on_delete else '-'
            null = ', null' if f.null else ''
            print(f'  {f.name:<22} FK -> {f.related_model._meta.label:<35} on_delete={onDelete}{null}')
        else:
            null = ', null' if f.null else ''
            extra = f', unique={f.unique}' if f.unique else ''
            print(f'  {f.name:<22} {f.get_internal_type():<20}{null}{extra}')

    for f in meta.local_many_to_many:
        print(f'  {f.name:<22} M2M -> {f.related_model._meta.label}')

    # Incoming joins: which other tables point AT this model
    incoming = [
        f'{rel.model._meta.label}.{rel.name}'
        for rel in meta.related_objects
        if rel.one_to_many or rel.one_to_one
    ]
    if incoming:
        print('INCOMING JOINS (other tables referencing this one):')
        for ref in sorted(incoming):
            print(f'  {ref}')
