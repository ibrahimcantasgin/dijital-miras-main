import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest } from '../services/api.js';
import {
  checkWebCryptoSupport,
  decryptTextCompact,
  unwrapVaultKey,
} from '../crypto/index.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  // Sıfır Bilgi: masterKey YALNIZCA tarayıcı belleğinde (React state) tutulur, diske yazılmaz!
  const [masterKeyBytes, setMasterKeyBytes] = useState(null);
  const [vaults, setVaults] = useState([]);
  const [activeVaultId, setActiveVaultId] = useState(null);
  // Çözülmüş kasa anahtarları ve adları (yalnız bellekte)
  const [unlockedVaults, setUnlockedVaults] = useState({});
  const [cryptoSupport, setCryptoSupport] = useState({ checked: false, supported: true, reason: null });
  const [pendingConsent, setPendingConsent] = useState(null);

  useEffect(() => {
    checkWebCryptoSupport().then((res) => {
      setCryptoSupport({ checked: true, ...res });
    });
  }, []);

  const refreshMe = useCallback(async () => {
    try {
      const data = await apiRequest('/auth/me');
      setUser(data.kullanici);
      if (data.yeniAydinlatmaGerekli && data.guncelAydinlatma) {
        setPendingConsent(data.guncelAydinlatma);
      } else {
        setPendingConsent(null);
      }
    } catch {
      setUser(null);
      setMasterKeyBytes(null);
      setVaults([]);
      setUnlockedVaults({});
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshMe();
  }, [refreshMe]);

  const loadOwnerVaults = useCallback(
    async (keyBytes = masterKeyBytes) => {
      if (!user || user.rol !== 'KASA_SAHIBI') return [];
      const data = await apiRequest('/vaults');
      const list = data.kasalar || [];
      setVaults(list);

      if (list.length > 0) {
        setActiveVaultId((prev) => (prev && list.some((v) => v.kasaNo === prev) ? prev : list[0].kasaNo));
      } else {
        setActiveVaultId(null);
      }

      if (keyBytes) {
        const nextUnlocked = {};
        for (const v of list) {
          try {
            const vaultKeyBytes = await unwrapVaultKey(keyBytes, v.sarmalanmisKasaAnahtari);
            const ad = await decryptTextCompact(vaultKeyBytes, v.sifreliAd);
            nextUnlocked[v.kasaNo] = { vaultKeyBytes, ad };
          } catch {
            // Anahtar çözülemezse kilitli bırak
          }
        }
        setUnlockedVaults(nextUnlocked);
      }
      return list;
    },
    [user, masterKeyBytes]
  );

  useEffect(() => {
    if (user?.rol === 'KASA_SAHIBI') {
      loadOwnerVaults();
    }
  }, [user, masterKeyBytes, loadOwnerVaults]);

  const loginSuccess = useCallback((kullanici, keyBytes = null, guncelAydinlatma = null) => {
    setUser(kullanici);
    if (keyBytes) setMasterKeyBytes(keyBytes);
    setPendingConsent(guncelAydinlatma || null);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setUser(null);
    setMasterKeyBytes(null);
    setVaults([]);
    setActiveVaultId(null);
    setUnlockedVaults({});
    setPendingConsent(null);
  }, []);

  const activeVault = vaults.find((v) => v.kasaNo === activeVaultId) || vaults[0] || null;
  const activeVaultUnlocked = activeVault ? unlockedVaults[activeVault.kasaNo] || null : null;

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        masterKeyBytes,
        setMasterKeyBytes,
        vaults,
        activeVault,
        activeVaultId,
        setActiveVaultId,
        activeVaultUnlocked,
        unlockedVaults,
        loadOwnerVaults,
        cryptoSupport,
        pendingConsent,
        setPendingConsent,
        loginSuccess,
        logout,
        refreshMe,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth AuthProvider içinde kullanılmalıdır.');
  return ctx;
}
