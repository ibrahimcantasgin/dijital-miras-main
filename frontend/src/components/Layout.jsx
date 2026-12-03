import React, { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  Briefcase,
  Users,
  ShieldCheck,
  HeartPulse,
  Lock,
  FileText,
  KeyRound,
  ScrollText,
  HelpCircle,
  LogOut,
  Menu,
  X,
  Diamond,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { StatusBadge } from './StatusBadge.jsx';
import { AlertBanner } from './AlertBanner.jsx';
import { ConsentModal } from './ConsentModal.jsx';
import { HelpDrawer } from './HelpDrawer.jsx';
import { apiRequest } from '../services/api.js';
import { deriveMasterCredentials } from '../crypto/index.js';
import tr from '../locales/tr.json';

function getNavItemsForRole(rol) {
  // AK-01: Rol bazlı menü
  switch (rol) {
    case 'KASA_SAHIBI':
      return [
        { to: '/sahip/kasalarim', label: tr.nav.kasalarim, Icon: Briefcase },
        { to: '/sahip/mirascilar', label: tr.nav.mirascilar, Icon: Users },
        { to: '/sahip/guvenilir-kisiler', label: tr.nav.guvenilirKisiler, Icon: ShieldCheck },
        { to: '/sahip/yasam-kaniti', label: tr.nav.yasamKaniti, Icon: HeartPulse },
        { to: '/sahip/guvenlik', label: tr.nav.guvenlik, Icon: Lock },
      ];
    case 'MIRASCI':
      return [
        { to: '/mirasci/kasalarim', label: tr.nav.kasalarim, Icon: Briefcase },
        { to: '/mirasci/taleplerim', label: tr.nav.taleplerim, Icon: FileText },
      ];
    case 'GUVENILIR_KISI':
      return [
        { to: '/guvenilir/acik-talepler', label: tr.nav.acikTalepler, Icon: KeyRound },
      ];
    case 'SISTEM_YONETICISI':
      // UC-12 Tablo 4.20 adım 1: Menüde yalnızca "Denetim Günlüğü"
      return [
        { to: '/yonetici/denetim-gunlugu', label: tr.nav.denetimGunlugu, Icon: ScrollText },
      ];
    default:
      return [];
  }
}

export function Layout() {
  const {
    user,
    masterKeyBytes,
    setMasterKeyBytes,
    vaults,
    activeVault,
    setActiveVaultId,
    unlockedVaults,
    cryptoSupport,
    pendingConsent,
    setPendingConsent,
    logout,
  } = useAuth();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockErr, setUnlockErr] = useState('');

  const navItems = getNavItemsForRole(user?.rol);
  const initial = (user?.eposta || 'U')[0].toUpperCase();

  async function handleUnlockVaultKey(e) {
    e.preventDefault();
    setUnlockErr('');
    if (unlockPassword.length < 12) {
      setUnlockErr(tr.validation.shortPassword);
      return;
    }
    setUnlockBusy(true);
    try {
      const kdf = await apiRequest('/auth/kdf-params', {
        method: 'POST',
        body: { eposta: user.eposta },
      });
      const { masterKeyBytes: derived } = await deriveMasterCredentials(
        unlockPassword,
        kdf.istemciTuzu
      );
      setMasterKeyBytes(derived);
      setUnlockPassword('');
    } catch (err) {
      setUnlockErr(err.message || 'Ana parola doğrulanamadı.');
    } finally {
      setUnlockBusy(false);
    }
  }

  const sidebarContent = (
    <div className="flex flex-col h-full bg-brand-900 text-brand-50">
      <div className="flex items-center justify-between px-5 py-5 border-b border-brand-800">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-brand-600 text-white">
            <Diamond className="w-4 h-4 fill-current" aria-hidden="true" />
          </span>
          <span className="font-bold tracking-tight text-white text-base">{tr.app.name}</span>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="md:hidden p-1 rounded text-brand-200 hover:text-white"
          aria-label="Menüyü kapat"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1" aria-label="Ana gezinme">
        {navItems.map(({ to, label, Icon }) => (
          <NavLink
            key={to}
            to={to}
            onClick={() => setMobileMenuOpen(false)}
            className={({ isActive }) =>
              `flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-white text-brand-950 shadow-sm'
                  : 'text-brand-100 hover:bg-brand-800 hover:text-white'
              }`
            }
          >
            <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{label}</span>
          </NavLink>
        ))}

        {user?.rol !== 'SISTEM_YONETICISI' && (
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              setHelpOpen(true);
            }}
            className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium text-brand-100 hover:bg-brand-800 hover:text-white transition-colors"
          >
            <HelpCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{tr.nav.yardim}</span>
          </button>
        )}
      </nav>

      <div className="p-4 border-t border-brand-800">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-full bg-brand-600 text-white font-bold text-sm flex items-center justify-center shrink-0">
            {initial}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-white truncate" title={user?.eposta}>
              {user?.eposta}
            </p>
            <p className="text-[11px] text-brand-200">{tr.roles[user?.rol] || user?.rol}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={logout}
          className="mt-3 w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-medium bg-brand-800 hover:bg-brand-700 text-white transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{tr.nav.cikis}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#f4f6f5]">
      {/* Masaüstü Sol Sidebar (Şekil 3.1–3.6) */}
      <aside className="hidden md:block w-64 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobil Drawer (360px uyumlu, AK-06) */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div className="w-64 max-w-[80vw] h-full shadow-2xl">{sidebarContent}</div>
          <div
            className="flex-1 bg-slate-900/50"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
        </div>
      )}

      {/* Ana İçerik Alanı */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Mobil Üst Çubuk & Kasa Sahibi Durum Barı (AK-05) */}
        <header className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-slate-200 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-2 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50"
              aria-label="Menüyü aç"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="md:hidden font-bold text-brand-900 text-sm">{tr.app.name}</span>

            {/* AK-05: Kasa durumu sahibin tüm sayfalarında görünür */}
            {user?.rol === 'KASA_SAHIBI' && vaults.length > 0 && activeVault && (
              <div className="flex flex-wrap items-center gap-2.5">
                <label htmlFor="active-vault-select" className="text-xs font-medium text-slate-600">
                  Etkin Kasa:
                </label>
                <select
                  id="active-vault-select"
                  value={activeVault.kasaNo}
                  onChange={(e) => setActiveVaultId(Number(e.target.value))}
                  className="text-sm font-semibold text-slate-900 bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 max-w-[200px] sm:max-w-xs"
                >
                  {vaults.map((v) => {
                    const dec = unlockedVaults[v.kasaNo];
                    return (
                      <option key={v.kasaNo} value={v.kasaNo}>
                        {dec ? `${dec.ad} (${v.kisaKod})` : `Kasa ${v.kisaKod}`}
                      </option>
                    );
                  })}
                </select>
                <StatusBadge status={activeVault.durum} />
              </div>
            )}
          </div>

          {user?.rol === 'KASA_SAHIBI' && activeVault?.acikSurecDurum === 'SURUYOR' && (
            <NavLink
              to="/sahip/yasam-kaniti"
              className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-orange-100 text-orange-900 border border-orange-300 hover:bg-orange-200"
            >
              Onay süreci aktif — Durdurmak için tıklayın
            </NavLink>
          )}
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-5xl w-full mx-auto space-y-5">
          {/* FR-4.2.6: Web Crypto desteklenmiyorsa tüm şifreleme işlemleri devre dışı uyarısı */}
          {cryptoSupport.checked && !cryptoSupport.supported && (
            <AlertBanner type="error" message={cryptoSupport.reason || tr.app.webCryptoUnsupported} />
          )}

          {/* Sayfa yenilendiyse tarayıcı belleğindeki masterKey silinmiştir; şifreleme için yeniden kilidi aç */}
          {user?.rol === 'KASA_SAHIBI' && !masterKeyBytes && (
            <form
              onSubmit={handleUnlockVaultKey}
              className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-3"
            >
              <p className="text-sm font-semibold text-amber-950">
                Sıfır Bilgi Güvenliği: Tarayıcı belleğindeki şifreleme anahtarı yenilendi
              </p>
              <p className="text-xs text-amber-900">
                Ana parolanız sunucuda veya tarayıcı deposunda saklanmadığı için sayfa yenilemesinden
                sonra kasa içeriğini çözmek ve yeni varlık şifrelemek için ana parolanızı yeniden girin.
              </p>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="password"
                  value={unlockPassword}
                  onChange={(e) => setUnlockPassword(e.target.value)}
                  placeholder="Ana parolanız (en az 12 karakter)"
                  aria-label="Ana parolanız"
                  className="flex-1 px-3 py-2 text-sm bg-white border border-amber-400 rounded-lg"
                />
                <button
                  type="submit"
                  disabled={unlockBusy || !cryptoSupport.supported}
                  className="px-4 py-2 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
                >
                  {unlockBusy ? 'Anahtar türetiliyor...' : 'Kasaları Çöz'}
                </button>
              </div>
              {unlockErr && <p className="text-xs font-medium text-red-700">✕ {unlockErr}</p>}
            </form>
          )}

          <Outlet />
        </main>
      </div>

      {/* Dİ-6.1.6: Yeni sürüm aydınlatma metni onayı */}
      <ConsentModal consent={pendingConsent} onAccepted={() => setPendingConsent(null)} />

      {/* KB-1..KB-4 Yardım Paneli */}
      <HelpDrawer open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}
