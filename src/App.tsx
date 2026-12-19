import React, { useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './components/ToastContext.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { DashboardLayout } from './layouts/DashboardLayout.tsx';
import { AgentControlPage } from './pages/AgentControlPage.tsx';
import { ArchitectureExplorerPage } from './pages/ArchitectureExplorerPage.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { CodeRepairsPage } from './pages/CodeRepairsPage.tsx';
import { CodeReviewPage } from './pages/CodeReviewPage.tsx';
import { DependenciesPage } from './pages/DependenciesPage.tsx';
import { DeploymentIntelligencePage } from './pages/DeploymentIntelligencePage.tsx';
import { DocumentationCenterPage } from './pages/DocumentationCenterPage.tsx';
import { ErrorIntelligencePage } from './pages/ErrorIntelligencePage.tsx';
import { GitHubConnectionsPage } from './pages/GitHubConnectionsPage.tsx';
import { IncidentInvestigationPage } from './pages/IncidentInvestigationPage.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { NotificationsPage } from './pages/NotificationsPage.tsx';
import { OverviewPage } from './pages/OverviewPage.tsx';
import { ProductionMonitoringPage } from './pages/ProductionMonitoringPage.tsx';
import { ProjectDetailPage } from './pages/ProjectDetailPage.tsx';
import { ProjectsPage } from './pages/ProjectsPage.tsx';
import { ReleaseRiskPage } from './pages/ReleaseRiskPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { RepositoriesPage } from './pages/RepositoriesPage.tsx';
import { RepositoryDetailPage } from './pages/RepositoryDetailPage.tsx';
import { SecurityCenterPage } from './pages/SecurityCenterPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { TeamCollaborationPage } from './pages/TeamCollaborationPage.tsx';
import { TestVerificationPage } from './pages/TestVerificationPage.tsx';

function ProtectedRoutes() {
  const { user, loading } = useAuth();
  const [authView, setAuthView] = useState<'landing' | 'login' | 'register'>('landing');

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#060E1F] text-slate-300 text-sm">
        Restoring workspace session...
      </div>
    );
  }

  if (!user) {
    if (authView === 'landing') {
      return <LandingPage onGetStarted={(mode) => setAuthView(mode || 'register')} />;
    }
    return <AuthPage initialMode={authView} onBackToLanding={() => setAuthView('landing')} />;
  }

  return (
    <DashboardLayout>
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/github" element={<GitHubConnectionsPage />} />
        <Route path="/projects" element={<ProjectsPage />} />
        <Route path="/projects/:id" element={<ProjectDetailPage />} />
        <Route path="/repositories" element={<RepositoriesPage />} />
        <Route path="/repositories/:id" element={<RepositoryDetailPage />} />
        <Route path="/pipelines" element={<RepositoriesPage pipelinesFocus />} />
        <Route path="/agent" element={<AgentControlPage />} />
        <Route path="/code-review" element={<CodeReviewPage />} />
        <Route path="/errors" element={<ErrorIntelligencePage />} />
        <Route path="/repairs" element={<CodeRepairsPage />} />
        <Route path="/testing" element={<TestVerificationPage />} />
        <Route path="/dependencies" element={<DependenciesPage />} />
        <Route path="/architecture" element={<ArchitectureExplorerPage />} />
        <Route path="/deployments" element={<DeploymentIntelligencePage />} />
        <Route path="/release-risk" element={<ReleaseRiskPage />} />
        <Route path="/monitoring" element={<ProductionMonitoringPage />} />
        <Route path="/incidents" element={<IncidentInvestigationPage />} />
        <Route path="/security" element={<SecurityCenterPage />} />
        <Route path="/docs" element={<DocumentationCenterPage />} />
        <Route path="/team" element={<TeamCollaborationPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </DashboardLayout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <BrowserRouter>
          <ProtectedRoutes />
        </BrowserRouter>
      </ToastProvider>
    </AuthProvider>
  );
}
