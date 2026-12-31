import { useEffect, useState, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Layout } from "./components/Layout";
import { slaveHasPage } from "./lib/cluster";
import { forgetPage, rememberedPage, SignInFirst } from "./lib/returnTo";
import { SessionProvider, useSession } from "./lib/session";
import type { User } from "./lib/types";
import { AuditPage } from "./pages/Audit";
import { ChangePasswordPage } from "./pages/ChangePassword";
import { CbomPage } from "./pages/Cbom";
import { ChecksPage } from "./pages/Checks";
import { ChangesPage } from "./pages/Changes";
import { ClusterPage } from "./pages/Cluster";
import { ClusterNodePage } from "./pages/ClusterNode";
import { ConfigurationsPage } from "./pages/Configurations";
import { CredentialsPage } from "./pages/Credentials";
import { CryptoPage } from "./pages/Crypto";
import { DashboardPage } from "./pages/Dashboard";
import { DeviceDetailPage } from "./pages/DeviceDetail";
import { DevicesPage } from "./pages/Devices";
import { DocsPage } from "./pages/Docs";
import { LandingPage } from "./pages/Landing";
import { MapPage } from "./pages/Map";
import { MibsPage } from "./pages/Mibs";
import { NetworksPage } from "./pages/Networks";
import { ProfilePage } from "./pages/Profile";
import { ScanDetailPage, ScansPage } from "./pages/Scans";
import { SettingsPage } from "./pages/Settings";
import { SetupTwoFactorPage } from "./pages/SetupTwoFactor";
import { SubnetsPage } from "./pages/Subnets";
import { TokensPage } from "./pages/Tokens";
import { UsersPage } from "./pages/Users";

function Gate({ children, admin }: { children: ReactNode; admin?: boolean }) {
  const { user, isAdmin, nodeRole } = useSession();
  const { pathname, search, hash } = useLocation();
  if (user === undefined) return <div className="center-page muted">Loading…</div>;
  if (user === null) return <SignInFirst path={`${pathname}${search}${hash}`} />;
  if (user.mustChangePassword) return <Navigate to="/change-password" replace />;
  if (user.mfaSetupRequired) return <Navigate to="/setup-two-factor" replace />;
  if (nodeRole === null) return <div className="center-page muted">Loading…</div>;
  // A slave (#162) holds no inventory: its networks, devices, and settings are on the master.
  if (nodeRole === "slave" && !slaveHasPage(pathname)) return <Navigate to="/cluster" replace />;
  if (admin && !isAdmin) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

function Home() {
  const { user } = useSession();
  if (user === undefined) return <div className="center-page muted">Loading…</div>;
  if (user) return <GoOn step={firstStep(user)} />;
  return <LandingPage />;
}

/** After signing in: the step a first sign-in still has, else the page that was asked for (#342), else the dashboard. */
function GoOn({ step }: { step: string | null }) {
  const [to] = useState(() => step ?? (rememberedPage() || "/dashboard"));
  useEffect(() => forgetPage(), []);
  return <Navigate to={to} replace />;
}

function ForcedChange() {
  const { user } = useSession();
  if (user === undefined) return <div className="center-page muted">Loading…</div>;
  if (user === null) return <Navigate to="/" replace />;
  if (!user.mustChangePassword) return <Navigate to={firstStep(user) ?? "/dashboard"} replace />;
  return <ChangePasswordPage />;
}

/** The first-sign-in step a user still has to finish: a new password, then (built-in admin) two-factor setup. */
function firstStep(user: User): string | null {
  if (user.mustChangePassword) return "/change-password";
  if (user.mfaSetupRequired) return "/setup-two-factor";
  return null;
}

function RequiredTwoFactor() {
  const { user } = useSession();
  if (user === undefined) return <div className="center-page muted">Loading…</div>;
  if (user === null) return <Navigate to="/" replace />;
  if (user.mustChangePassword || !user.mfaSetupRequired) return <Navigate to={firstStep(user) ?? "/dashboard"} replace />;
  return <SetupTwoFactorPage />;
}

export function App() {
  return (
    <SessionProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/change-password" element={<ForcedChange />} />
          <Route path="/setup-two-factor" element={<RequiredTwoFactor />} />
          <Route path="/docs/*" element={<Gate><DocsPage /></Gate>} />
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
            <Route path="/map" element={<MapPage />} />
            <Route path="/crypto" element={<CryptoPage />} />
            <Route path="/cbom" element={<CbomPage />} />
            <Route path="/networks" element={<NetworksPage />} />
            <Route path="/scans" element={<ScansPage />} />
            <Route path="/scans/:id" element={<ScanDetailPage />} />
            <Route path="/changes" element={<ChangesPage />} />
            <Route path="/subnets" element={<SubnetsPage />} />
            <Route path="/configurations" element={<ConfigurationsPage />} />
            <Route path="/checks" element={<ChecksPage />} />
            <Route path="/credentials" element={<CredentialsPage />} />
            <Route path="/mibs" element={<MibsPage />} />
            <Route path="/cluster" element={<ClusterPage />} />
            <Route path="/cluster/nodes/:id" element={<ClusterNodePage />} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/settings" element={<Gate admin><SettingsPage /></Gate>} />
            <Route path="/users" element={<Gate admin><UsersPage /></Gate>} />
            <Route path="/tokens" element={<Gate admin><TokensPage /></Gate>} />
            <Route path="/audit" element={<Gate admin><AuditPage /></Gate>} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </SessionProvider>
  );
}
