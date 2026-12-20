import AdminCountries from "./pages/AdminCountries";
import SystemConsole from "./pages/SystemConsole";
import Spares from "./pages/Spares";
import Licences from "./pages/Licences";
import Calendar from "./pages/Calendar";
import { Navigate, Route, Routes } from "react-router-dom";
import { useApp } from "./ctx";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import Assets from "./pages/Assets";
import AssetForm from "./pages/AssetForm";
import AssetDetail from "./pages/AssetDetail";
import Approvals from "./pages/Approvals";
import Alerts from "./pages/Alerts";
import SyncCentre from "./pages/SyncCentre";
import AdminAssistant from "./pages/AdminAssistant";
import AdminCurrency from "./pages/AdminCurrency";
import AdminOps from "./pages/AdminOps";
import Delegations from "./pages/Delegations";
import AccessReviews from "./pages/AccessReviews";
import AdminIndustry from "./pages/AdminIndustry";
import AuditLog from "./pages/AuditLog";
import Scan from "./pages/Scan";
import AdminUsers from "./pages/AdminUsers";
import RoleLibrary from "./pages/RoleLibrary";
import Assistant from "./pages/Assistant";
import AdminOrg from "./pages/AdminOrg";
import AdminBranding from "./pages/AdminBranding";
import Import from "./pages/Import";
import Maintenance from "./pages/Maintenance";
import Chemicals from "./pages/Chemicals";
import AdminAlerts from "./pages/AdminAlerts";
import Reports from "./pages/Reports";
import Analytics from "./pages/Analytics";
import AdminPlatform from "./pages/AdminPlatform";
import MyNotifications from "./pages/MyNotifications";
import AdminCategories from "./pages/AdminCategories";
import ChangePassword from "./pages/ChangePassword";
import Security from "./pages/Security";
import AdminIntegrations from "./pages/AdminIntegrations";
import { Forgot, SetPassword, SsoComplete } from "./pages/PublicAuth";
import Shell from "./components/Shell";
import VaultGate from "./VaultGate";

export default function App() {
  const { me, loading, toasts, vault } = useApp();
  if (loading) return <div className="center"><span className="spinner" aria-label="Loading" /></div>;
  if (!me) return <><Routes><Route path="/forgot" element={<Forgot />} /><Route path="/set-password" element={<SetPassword />} /><Route path="/sso-complete" element={<SsoComplete />} /><Route path="*" element={<Login />} /></Routes><Toasts t={toasts} /></>;
  if (!me.mfaSetupRequired && vault !== "open") return <><VaultGate /><Toasts t={toasts} /></>;
  if (me.mfaSetupRequired) return <><div className="shell"><main className="main"><Security /></main></div><Toasts t={toasts} /></>;
  if (me.mustChangePassword) return <><ChangePassword /><Toasts t={toasts} /></>;
  return (
    <>
      <Shell>
        <Routes>
          <Route path="/" element={me.isSystem && !me.portal ? <Navigate to="/system" /> : <Dashboard />} /><Route path="/system" element={me.isSystem ? <SystemConsole /> : <Navigate to="/" />} /><Route path="/assets" element={<Assets />} />
          <Route path="/assets/new" element={<AssetForm />} /><Route path="/assets/:id" element={<AssetDetail />} />
          <Route path="/assets/:id/edit" element={<AssetForm />} />
          <Route path="/approvals" element={<Approvals />} /><Route path="/alerts" element={<Alerts />} />
          <Route path="/sync" element={<SyncCentre />} /><Route path="/audit" element={<AuditLog />} /><Route path="/scan" element={<Scan />} />
          <Route path="/import" element={<Import />} /><Route path="/admin/users" element={<AdminUsers />} /><Route path="/admin/role-library" element={<RoleLibrary />} /><Route path="/assistant" element={me.assistant ? <Assistant /> : <Navigate to="/" />} /><Route path="/admin/org" element={<AdminOrg />} /><Route path="/admin/branding" element={me.isSystem && me.portal ? <AdminBranding /> : <Navigate to="/" />} />
          <Route path="/maintenance" element={<Maintenance />} /><Route path="/chemicals" element={<Chemicals />} /><Route path="/admin/alerts" element={<AdminAlerts />} /><Route path="/admin/categories" element={<AdminCategories />} /><Route path="/me/notifications" element={<MyNotifications />} />
          <Route path="/admin/countries" element={<AdminCountries />} /><Route path="/admin/ops" element={<AdminOps />} /><Route path="/admin/assistant" element={<AdminAssistant />} /><Route path="/admin/currency" element={<AdminCurrency />} /><Route path="/delegations" element={<Delegations />} /><Route path="/admin/access-reviews" element={<AccessReviews />} /><Route path="/admin/industry" element={me.isSystem && me.portal ? <AdminIndustry /> : <Navigate to="/" />} /><Route path="/spares" element={<Spares />} /><Route path="/licences" element={<Licences />} /><Route path="/calendar" element={<Calendar />} /><Route path="/analytics" element={<Analytics />} /><Route path="/reports" element={<Reports />} /><Route path="/security" element={<Security />} /><Route path="/admin/integrations" element={<AdminIntegrations />} /><Route path="/admin/platform" element={<AdminPlatform />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </Shell>
      <Toasts t={toasts} />
    </>
  );
}
const Toasts = ({ t }: { t: { id: number; m: string; kind: string }[] }) => <div className="toasts" role="status" aria-live="polite">{t.map((x) => <div key={x.id} className={`toast ${x.kind}`}>{x.m}</div>)}</div>;
