import uuid

from django.conf import settings
from django.contrib.auth.models import AbstractBaseUser, BaseUserManager, PermissionsMixin
from django.db import models


class TimeStampedModel(models.Model):
    """Base abstract model providing created_at."""

    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        abstract = True


class Role(models.Model):
    """5-tier RBAC role with module-level permission flags (JSONB)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=50, unique=True)
    permissions = models.JSONField(
        default=dict,
        help_text='Module-level RBAC flags, e.g. {"projects": {"read": true, "write": false}}',
    )
    description = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'roles_role'
        ordering = ['name']

    def __str__(self):
        return self.name


class Department(models.Model):
    """Organizational department; head is a User (circular FK, handled below)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=100, unique=True)
    code = models.CharField(max_length=20, unique=True)
    # FK -> accounts_user.id, ON DELETE SET NULL (defined after User via string ref)
    head = models.ForeignKey(
        'accounts.User',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='departments_headed',
    )
    description = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'departments_department'
        ordering = ['name']

    def __str__(self):
        return f'{self.name} ({self.code})'


class UserManager(BaseUserManager):
    def create_user(self, email, password=None, **extra_fields):
        if not email:
            raise ValueError('Users must have an email address')
        email = self.normalize_email(email)
        user = self.model(email=email, **extra_fields)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_superuser(self, email, password=None, **extra_fields):
        extra_fields.setdefault('is_staff', True)
        extra_fields.setdefault('is_superuser', True)
        extra_fields.setdefault('is_active', True)
        if extra_fields.get('is_staff') is not True:
            raise ValueError('Superuser must have is_staff=True.')
        return self.create_user(email, password, **extra_fields)


class User(AbstractBaseUser, PermissionsMixin):
    """Custom Django user — login via email; employee_code is the HR identifier."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    employee_code = models.CharField(max_length=30, unique=True)
    email = models.EmailField(max_length=255, unique=True, db_index=True)
    password = models.CharField(max_length=255)
    full_name = models.CharField(max_length=150)
    designation = models.CharField(max_length=100, blank=True, default='')
    avatar_blob_path = models.CharField(max_length=500, null=True, blank=True)
    role = models.ForeignKey(
        Role,
        on_delete=models.PROTECT,
        related_name='users',
    )
    department = models.ForeignKey(
        Department,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='members',
    )
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False)
    # Team roster availability — set by Admin/Manager from Team Details, or
    # self-service from Settings (live status switcher, item 6).
    AVAILABILITY_CHOICES = [
        ('Available', 'Available'),
        ('Busy', 'Busy'),
        ('On Leave', 'On Leave'),
        ('In Meeting', 'In Meeting'),
    ]
    availability = models.CharField(
        max_length=20,
        choices=AVAILABILITY_CHOICES,
        default='Available',
    )
    # Denormalized metrics stored on the row (kept in sync by the signal
    # receivers in tasks/ and resources/ signals.py):
    #   performance_pct = round(completed_tasks / assigned_tasks * 100)
    #   workload_pct    = sum of active resource-allocation workload_pct
    performance_pct = models.PositiveSmallIntegerField(default=0)
    workload_pct = models.PositiveSmallIntegerField(default=0)
    last_seen_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    objects = UserManager()

    USERNAME_FIELD = 'email'
    REQUIRED_FIELDS = ['employee_code', 'full_name']

    class Meta:
        db_table = 'accounts_user'
        ordering = ['full_name']

    def __str__(self):
        return f'{self.full_name} <{self.email}>'


def next_employee_code():
    """Next flat sequence ID: EMP-0001, EMP-0002, … — no role sub-categories.

    One shared counter for every role (Admin, Manager, Client, Employee all
    draw from the same pool). Uses max+1 rather than first-free so a deleted
    row's ID is never reissued; the trailing loop covers any manual code that
    already occupies the slot.
    """
    import re
    highest = 0
    for code in User.objects.values_list('employee_code', flat=True):
        m = re.search(r'EMP-(\d+)$', code or '')
        if m:
            highest = max(highest, int(m.group(1)))
    n = highest + 1
    while User.objects.filter(employee_code=f'EMP-{n:04d}').exists():
        n += 1
    return f'EMP-{n:04d}'


class AuditLog(models.Model):
    """Immutable-ish audit trail; actor SET NULL keeps history when users are removed."""

    id = models.BigAutoField(primary_key=True)
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='audit_logs',
    )
    action = models.CharField(max_length=100)
    target_model = models.CharField(max_length=100)
    target_id = models.CharField(max_length=64)
    metadata = models.JSONField(default=dict, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'accounts_auditlog'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['target_model', 'target_id']),
            models.Index(fields=['-created_at']),
        ]

    def __str__(self):
        return f'{self.action} on {self.target_model}:{self.target_id}'


class Attendance(models.Model):
    """Daily attendance log (self-marked). One row per user per day."""

    class Status(models.TextChoices):
        PRESENT = 'Present', 'Present'
        BUSY = 'Busy', 'Busy'
        ON_LEAVE = 'On Leave', 'On Leave'
        HALF_DAY = 'Half Day', 'Half Day'
        ABSENT = 'Absent', 'Absent'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='attendance_logs',
    )
    date = models.DateField(db_index=True)
    check_in_time = models.DateTimeField(null=True, blank=True)
    check_out_time = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PRESENT)
    notes = models.CharField(max_length=255, null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'accounts_attendance'
        constraints = [
            models.UniqueConstraint(fields=['user', 'date'], name='uniq_attendance_user_date'),
        ]
        ordering = ['-date', '-created_at']

    def __str__(self):
        return f'{self.user_id} {self.date} {self.status}'


class ClientProfile(models.Model):
    """Extended profile for Client-role users (company/contact details)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='client_profile',
    )
    company_name = models.CharField(max_length=200)
    contact_phone = models.CharField(max_length=30, blank=True, default='')
    industry = models.CharField(max_length=100, null=True, blank=True)
    address = models.TextField(null=True, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='client_profiles_created',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'accounts_clientprofile'

    def __str__(self):
        return f'{self.company_name} ({self.user_id})'


class UserPreferences(models.Model):
    """Per-user settings — accounts_userpreferences, 1:1 with accounts_user.

    Holds the Quiet Hours window, the Auto-DND-while-in-meeting flag and the
    role-based notification event toggles (`event_preferences` JSON: keys are
    the caller's role event ids, `False` suppresses that notification type).
    """

    user = models.OneToOneField(
        User,
        on_delete=models.CASCADE,
        related_name='preferences',
    )
    quiet_hours_enabled = models.BooleanField(default=False)
    quiet_hours_start = models.TimeField(null=True, blank=True)  # default 22:00
    quiet_hours_end = models.TimeField(null=True, blank=True)    # default 07:00
    dnd_in_meeting = models.BooleanField(default=True)
    event_preferences = models.JSONField(default=dict, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'accounts_userpreferences'

    def __str__(self):
        return f'Preferences <{self.user_id}>'
