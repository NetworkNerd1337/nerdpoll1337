import type { ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { SessionProvider, useSession } from "./lib/session";
import { AuditPage } from "./pages/Audit";
import { ChangePasswordPage } from "./pages/ChangePassword";
import { CredentialsPage } from "./pages/Credentials";
import { DashboardPage } from "./pages/Dashboard";
import { DeviceDetailPage } from "./pages/DeviceDetail";
import { DevicesPage } from "./pages/Devices";
import { LandingPage } from "./pages/Landing";
import { MibsPage } from "./pages/Mibs";
import { NetworksPage } from "./pages/Networks";
import { ProfilePage } from "./pages/Profile";
import { ScanDetailPage, ScansPage } from "./pages/Scans";
import { SettingsPage } from "./pages/Settings";
import { UsersPage } from "./pages/Users";

function Gate({ children, admin }: { children: ReactNode; admin?: boolean }) {
  const { user, isAdmin } = useSession();
  if (user === undefined) return <div className="center-page muted">Loading…</div>;
  if (user === null) return <Navigate to="/" replace />;
  if (user.mustChangePassword) return <Navigate to="/change-password" replace />;
  if (admin && !isAdmin) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

function Home() {
  const { user } = useSession();
  if (user === undefined) return <div className="center-page muted">Loading…</div>;
  if (user) return <Navigate to={user.mustChangePassword ? "/change-password" : "/dashboard"} replace />;
  return <LandingPage />;
}

function ForcedChange() {
  const { user } = useSession();
  if (user === undefined) return <div className="center-page muted">Loading…</div>;
  if (user === null) return <Navigate to="/" replace />;
  if (!user.mustChangePassword) return <Navigate to="/dashboard" replace />;
  return <ChangePasswordPage />;
}

export function App() {
  return (
    <SessionProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/change-password" element={<ForcedChange />} />
          <Route
            element={
              <Gate>
                <Layout />
              </Gate>
            }
          >
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/devices" element={<DevicesPage />} />
            <Route path="/devices/:id" element={<DeviceDetailPage />} />
            <Route path="/networks" element={<NetworksPage />} />
            <Route path="/scans" element={<ScansPage />} />
            <Route path="/scans/:id" element={<ScanDetailPage />} />
            <Route path="/credentials" element={<CredentialsPage />} />
            <Route path="/mibs" element={<MibsPage />} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/settings" element={<Gate admin><SettingsPage /></Gate>} />
            <Route path="/users" element={<Gate admin><UsersPage /></Gate>} />
            <Route path="/audit" element={<Gate admin><AuditPage /></Gate>} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </SessionProvider>
  );
}
