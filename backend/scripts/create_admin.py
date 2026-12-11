"""Create the administration login from environment variables.

Run: python scripts/create_admin.py
"""
import os
import sys

import django

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'core.settings')
django.setup()

from accounts.models import Role, User  # noqa: E402

# The login identifier (custom User uses email as USERNAME_FIELD)
EMAIL = os.environ.get('ADMIN_EMAIL', 'admin')
PASSWORD = os.environ['ADMIN_PASSWORD']

role, _ = Role.objects.get_or_create(
    name='Admin',
    defaults={
        'permissions': {
            'projects': {'read': True, 'write': True, 'delete': True},
            'finance': {'read': True, 'write': True, 'approve': True},
            'tasks': {'read': True, 'write': True, 'delete': True},
            'quality': {'read': True, 'write': True},
            'deployments': {'read': True, 'approve': True},
            'users': {'manage': True},
            'settings': {'manage': True},
        },
        'description': 'Full system administration access',
    },
)

user, created = User.objects.get_or_create(
    email=EMAIL,
    defaults={
        'employee_code': 'ADMIN',
        'full_name': 'Administrator',
        'designation': 'System Administrator',
        'role': role,
        'is_staff': True,
        'is_superuser': True,
        'is_active': True,
    },
)

# Always set the password with proper hashing (get_or_create skips create_user)
user.role = role
user.is_staff = True
user.is_superuser = True
user.is_active = True
user.set_password(PASSWORD)
user.save()

# Verify the password works
from django.contrib.auth import authenticate  # noqa: E402

auth = authenticate(username=EMAIL, password=PASSWORD)
assert auth is not None, 'Authentication failed!'
print(f'{"Created" if created else "Updated"} admin login OK')
print(f'  login:    {EMAIL}')
print(f'  password: {PASSWORD}')
print(f'  role:     {role.name} | is_staff={user.is_staff} | is_superuser={user.is_superuser}')
print(f'  Django admin: http://127.0.0.1:8000/admin/')
