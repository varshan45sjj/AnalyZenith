from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register('roles', views.RoleViewSet)
router.register('departments', views.DepartmentViewSet)
router.register('users', views.UserViewSet)
router.register('audit-logs', views.AuditLogViewSet)
router.register('projects', views.ProjectViewSet)
router.register('budgets', views.BudgetViewSet)
router.register('expenses', views.ExpenseViewSet)
router.register('extra-funds', views.ExtraFundsRequestViewSet)
router.register('cost-history', views.CostHistoryViewSet)
router.register('allocations', views.ResourceAllocationViewSet)
router.register('milestones', views.MilestoneViewSet)
router.register('milestone-change-requests', views.MilestoneChangeRequestViewSet)
router.register('attendance', views.AttendanceViewSet)
router.register('tasks', views.TaskViewSet)
router.register('task-attachments', views.TaskAttachmentViewSet)
router.register('task-dependencies', views.TaskDependencyViewSet)
router.register('project-documents', views.ProjectDocumentViewSet)
router.register('daily-updates', views.DailyUpdateViewSet)
router.register('test-cases', views.TestCaseViewSet)
router.register('bugs', views.BugReportViewSet)
router.register('deployments', views.DeploymentViewSet)
router.register('incidents', views.IncidentViewSet)
router.register('notifications', views.NotificationViewSet)
router.register('reports', views.SavedReportViewSet)
router.register('admin/users', views.AdminUserViewSet, basename='admin-users')
router.register('admin/roles', views.AdminRoleViewSet, basename='admin-roles')

urlpatterns = [
    path('auth/login/', views.LoginView.as_view(), name='api-login'),
    path('auth/me/', views.MeView.as_view(), name='api-me'),
    path('auth/logout/', views.LogoutView.as_view(), name='api-logout'),
    path('accounts/me/status/', views.MeStatusView.as_view(), name='api-me-status'),
    path('accounts/me/password/', views.MePasswordView.as_view(), name='api-me-password'),
    path('accounts/me/attendance/', views.MeAttendanceView.as_view(), name='api-me-attendance'),
    path('accounts/me/settings/', views.MeSettingsView.as_view(), name='api-me-settings'),
    path('accounts/me/avatar/', views.MeAvatarView.as_view(), name='api-me-avatar'),
    path('clients/', views.NewClientView.as_view(), name='api-new-client'),
    path('team/', views.TeamView.as_view(), name='api-team'),
    path('users/<uuid:pk>/employee-id/', views.UserEmployeeIdView.as_view(), name='api-user-employee-id'),
    path('projects/<uuid:pk>/milestones/', views.ProjectMilestonesView.as_view(), name='api-project-milestones'),
    path('projects/<uuid:pk>/milestones/<uuid:mid>/', views.ProjectMilestoneDetailView.as_view(), name='api-project-milestone'),
    path('projects/<uuid:pk>/deliverables/', views.ProjectDeliverablesView.as_view(), name='api-project-deliverables'),
    path('projects/<uuid:pk>/deliverables/<uuid:did>/', views.ProjectDeliverableDetailView.as_view(), name='api-project-deliverable'),
    path('projects/<uuid:pk>/budget/', views.ProjectBudgetView.as_view(), name='api-project-budget'),
    path('budgets/<uuid:pk>/approve/', views.BudgetApproveView.as_view(), name='api-budget-approve'),
    path('my-projects/', views.MyProjectsView.as_view(), name='api-my-projects'),
    path('task-activity/latest/', views.TaskActivityLatestView.as_view(), name='api-task-activity-latest'),
    path('stats/', views.StatsView.as_view(), name='api-stats'),
    path('', include(router.urls)),
]
