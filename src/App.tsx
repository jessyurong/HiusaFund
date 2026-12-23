import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import Layout from './components/Layout';
import Spinner from './components/Spinner';
import LoginPage from './pages/LoginPage';
import MembersPage from './pages/MembersPage';
import DashboardPage from './pages/DashboardPage';
import AuditPage from './pages/AuditPage';
import LoansPage from './pages/LoansPage';
import FinancesPage from './pages/FinancesPage';
import AttendancePage from './pages/AttendancePage';
import SettingsPage from './pages/SettingsPage';
import ReportsPage from './pages/ReportsPage';
import UserManagementPage from './pages/UserManagementPage';
import AboutPage from './pages/AboutPage';
import LoanRequestsPage from './pages/LoanRequestsPage';

function Protected({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <Spinner full />;
  if (!user) return <Navigate to="/login" replace />;
  return <Layout>{children}</Layout>;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/"
            element={
              <Protected>
                <DashboardPage />
              </Protected>
            }
          />
          <Route
            path="/members"
            element={
              <Protected>
                <MembersPage />
              </Protected>
            }
          />
          <Route
            path="/loans"
            element={
              <Protected>
                <LoansPage />
              </Protected>
            }
          />
          <Route
            path="/finances"
            element={
              <Protected>
                <FinancesPage />
              </Protected>
            }
          />
          <Route
            path="/attendance"
            element={
              <Protected>
                <AttendancePage />
              </Protected>
            }
          />
          <Route
            path="/reports"
            element={
              <Protected>
                <ReportsPage />
              </Protected>
            }
          />
          <Route
            path="/settings"
            element={
              <Protected>
                <SettingsPage />
              </Protected>
            }
          />
          <Route
            path="/loan-requests"
            element={
              <Protected>
                <LoanRequestsPage />
              </Protected>
            }
          />
          <Route
            path="/audit"
            element={
              <Protected>
                <AuditPage />
              </Protected>
            }
          />
          <Route
            path="/users"
            element={
              <Protected>
                <UserManagementPage />
              </Protected>
            }
          />
          <Route
            path="/about"
            element={
              <Protected>
                <AboutPage />
              </Protected>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
