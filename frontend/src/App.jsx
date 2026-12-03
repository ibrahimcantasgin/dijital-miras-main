import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { Layout } from './components/Layout.jsx';

import { LoginPage } from './pages/LoginPage.jsx';
import { RegisterPage } from './pages/RegisterPage.jsx';
import { VerifyEmailPage } from './pages/VerifyEmailPage.jsx';
import { ConsentPublicPage } from './pages/ConsentPublicPage.jsx';

import { VaultsPage } from './pages/owner/VaultsPage.jsx';
import { AddAssetPage } from './pages/owner/AddAssetPage.jsx';
import { HeirsPage } from './pages/owner/HeirsPage.jsx';
import { GuardiansPage } from './pages/owner/GuardiansPage.jsx';
import { LifeProofPage } from './pages/owner/LifeProofPage.jsx';
import { SecurityPage } from './pages/owner/SecurityPage.jsx';

import { HeirVaultsPage } from './pages/heir/HeirVaultsPage.jsx';
import { HeirClaimsPage } from './pages/heir/HeirClaimsPage.jsx';
import { ClaimViewPage } from './pages/heir/ClaimViewPage.jsx';

import { GuardianClaimsPage } from './pages/guardian/GuardianClaimsPage.jsx';
import { AuditLogPage } from './pages/admin/AuditLogPage.jsx';

function homeRouteForRole(rol) {
  switch (rol) {
    case 'KASA_SAHIBI':
      return '/sahip/kasalarim';
    case 'MIRASCI':
      return '/mirasci/kasalarim';
    case 'GUVENILIR_KISI':
      return '/guvenilir/acik-talepler';
    case 'SISTEM_YONETICISI':
      return '/yonetici/denetim-gunlugu';
    default:
      return '/giris';
  }
}

function RequireRole({ allowed, children }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-600">
        Oturum kontrol ediliyor...
      </div>
    );
  }
  if (!user) return <Navigate to="/giris" replace />;
  if (!allowed.includes(user.rol)) {
    return <Navigate to={homeRouteForRole(user.rol)} replace />;
  }
  return children;
}

function RootRedirect() {
  const { user, loading } = useAuth();
  if (loading) return null;
  return <Navigate to={user ? homeRouteForRole(user.rol) : '/giris'} replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<RootRedirect />} />
          <Route path="/giris" element={<LoginPage />} />
          <Route path="/kayit" element={<RegisterPage />} />
          <Route path="/eposta-dogrula" element={<VerifyEmailPage />} />
          <Route path="/aydinlatma" element={<ConsentPublicPage />} />

          {/* Kasa Sahibi Rotaları (UC-02 .. UC-08) */}
          <Route
            path="/sahip"
            element={
              <RequireRole allowed={['KASA_SAHIBI']}>
                <Layout />
              </RequireRole>
            }
          >
            <Route path="kasalarim" element={<VaultsPage />} />
            <Route path="varlik-ekle" element={<AddAssetPage />} />
            <Route path="mirascilar" element={<HeirsPage />} />
            <Route path="guvenilir-kisiler" element={<GuardiansPage />} />
            <Route path="yasam-kaniti" element={<LifeProofPage />} />
            <Route path="guvenlik" element={<SecurityPage />} />
          </Route>

          {/* Mirasçı Rotaları (UC-09, UC-10) */}
          <Route
            path="/mirasci"
            element={
              <RequireRole allowed={['MIRASCI']}>
                <Layout />
              </RequireRole>
            }
          >
            <Route path="kasalarim" element={<HeirVaultsPage />} />
            <Route path="taleplerim" element={<HeirClaimsPage />} />
            <Route path="talep/:talepNo" element={<ClaimViewPage />} />
          </Route>

          {/* Güvenilir Kişi Rotaları (UC-11) */}
          <Route
            path="/guvenilir"
            element={
              <RequireRole allowed={['GUVENILIR_KISI']}>
                <Layout />
              </RequireRole>
            }
          >
            <Route path="acik-talepler" element={<GuardianClaimsPage />} />
          </Route>

          {/* Sistem Yöneticisi Rotaları (UC-12) */}
          <Route
            path="/yonetici"
            element={
              <RequireRole allowed={['SISTEM_YONETICISI']}>
                <Layout />
              </RequireRole>
            }
          >
            <Route path="denetim-gunlugu" element={<AuditLogPage />} />
          </Route>

          <Route path="*" element={<RootRedirect />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
