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
router.register('allocations', views.ResourceAllocationViewSet)
router.register('milestones', views.MilestoneViewSet)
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

urlpatterns = [
    path('auth/login/', views.LoginView.as_view(), name='api-login'),
    path('auth/me/', views.MeView.as_view(), name='api-me'),
    path('auth/logout/', views.LogoutView.as_view(), name='api-logout'),
    path('my-projects/', views.MyProjectsView.as_view(), name='api-my-projects'),
    path('stats/', views.StatsView.as_view(), name='api-stats'),
    path('', include(router.urls)),
]
