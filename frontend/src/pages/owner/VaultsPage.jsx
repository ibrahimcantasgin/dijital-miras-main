import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Eye, EyeOff, Trash2, Lock, CheckCircle2, Circle, Download } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { apiRequest } from '../../services/api.js';
import {
  decryptAsset,
  encryptTextCompact,
  generateVaultKeyBytes,
  wrapVaultKey,
} from '../../crypto/index.js';
import { sortTurkish } from '../../services/format.js';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import { AlertBanner } from '../../components/AlertBanner.jsx';
import { FieldError } from '../../components/FieldError.jsx';
import { ConfirmModal } from '../../components/ConfirmModal.jsx';
import tr from '../../locales/tr.json';

/**
 * UC-02 Dijital Kasa Oluştur & Varlık Listesi
 */
export function VaultsPage() {
  const {
    masterKeyBytes,
    vaults,
    activeVault,
    activeVaultUnlocked,
    loadOwnerVaults,
    cryptoSupport,
  } = useAuth();

  const [newVaultName, setNewVaultName] = useState('');
  const [nameErr, setNameErr] = useState('');
  const [creating, setCreating] = useState(false);

  const [assets, setAssets] = useState([]);
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [revealedIds, setRevealedIds] = useState({});
  const [deleteTarget, setDeleteTarget] = useState(null);

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const isLocked =
    activeVault?.durum === 'ONAY_SURECINDE' || activeVault?.durum === 'TALEBE_ACIK';

  const fetchAndDecryptAssets = useCallback(async () => {
    if (!activeVault || !activeVaultUnlocked?.vaultKeyBytes) {
      setAssets([]);
      return;
    }
    setLoadingAssets(true);
    try {
      const data = await apiRequest(`/vaults/${activeVault.kasaNo}/assets`);
      const decrypted = [];
      for (const item of data.varliklar || []) {
        try {
          const payload = await decryptAsset(
            activeVaultUnlocked.vaultKeyBytes,
            item.iv,
            item.sifreliIcerik
          );
          decrypted.push({
            varlikNo: item.varlikNo,
            eklenmeZamaniIstanbul: item.eklenmeZamaniIstanbul,
            ...payload,
          });
        } catch {
          // FR-4.9.7: GCM doğrulaması başarısız olan varlık gösterilmez
        }
      }
      // Dİ-6.1.10: Listeler Türkçe alfabeyle sıralanır
      setAssets(sortTurkish(decrypted, (a) => a.baslik));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingAssets(false);
    }
  }, [activeVault, activeVaultUnlocked]);

  useEffect(() => {
    fetchAndDecryptAssets();
  }, [fetchAndDecryptAssets]);

  async function handleCreateVault(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!newVaultName.trim()) {
      setNameErr(tr.validation.required);
      return;
    }
    setNameErr('');

    if (!cryptoSupport.supported || !masterKeyBytes) {
      setError('Önce ana parolanızla şifreleme anahtarını etkinleştirin.');
      return;
    }

    setCreating(true);
    try {
      // FR-4.2.1: Tarayıcıda 256-bit kasa anahtarı üret, kasa adını şifrele, anahtarı sarmala
      const vaultKey = generateVaultKeyBytes();
      const sifreliAd = await encryptTextCompact(vaultKey, newVaultName.trim());
      const sarmalanmisKasaAnahtari = await wrapVaultKey(masterKeyBytes, vaultKey);

      await apiRequest('/vaults', {
        method: 'POST',
        body: { sifreliAd, sarmalanmisKasaAnahtari },
      });

      setNewVaultName('');
      setSuccess('Yeni dijital kasa TASLAK durumunda oluşturuldu.');
      await loadOwnerVaults();
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  }

  async function confirmDeleteAsset() {
    if (!deleteTarget || !activeVault) return;
    try {
      await apiRequest(`/vaults/${activeVault.kasaNo}/assets/${deleteTarget.varlikNo}`, {
        method: 'DELETE',
      });
      setDeleteTarget(null);
      await loadOwnerVaults();
      await fetchAndDecryptAssets();
      setSuccess('Varlık kasadan kaldırıldı.');
    } catch (err) {
      setDeleteTarget(null);
      setError(err.message);
    }
  }

  function downloadAttachment(dosya) {
    const link = document.createElement('a');
    link.href = `data:${dosya.mime || 'application/octet-stream'};base64,${dosya.veriBase64}`;
    link.download = dosya.ad || 'belge';
    link.click();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Kasalarım</h1>
          <p className="text-sm text-slate-600">
            Tüm kasa adları ve varlıklar yalnızca bu cihazda AES-256-GCM ile şifrelenir.
          </p>
        </div>
        {activeVault && (
          <Link
            to={isLocked || !cryptoSupport.supported ? '#' : '/sahip/varlik-ekle'}
            onClick={(e) => {
              if (isLocked || !cryptoSupport.supported) {
                e.preventDefault();
                setError(isLocked ? 'Önce yaşam kanıtınızı onaylayın.' : tr.app.webCryptoUnsupported);
              }
            }}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg text-white ${
              isLocked || !cryptoSupport.supported
                ? 'bg-slate-400 cursor-not-allowed'
                : 'bg-brand-600 hover:bg-brand-700'
            }`}
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Varlık Ekle</span>
          </Link>
        )}
      </div>

      <AlertBanner type="error" message={error} />
      <AlertBanner type="success" message={success} />

      {/* Yeni Kasa Oluşturma Kartı (UC-02) */}
      <form
        onSubmit={handleCreateVault}
        className="bg-white rounded-xl border border-slate-200 p-5 space-y-3"
      >
        <h2 className="text-sm font-semibold text-slate-900">Yeni Dijital Kasa Oluştur</h2>
        <div className="flex flex-col sm:flex-row gap-3 items-start">
          <div className="flex-1 w-full">
            <label htmlFor="new-vault-name" className="block text-xs font-medium text-slate-700 mb-1">
              Kasa adı <span className="text-slate-500">(zorunlu — cihazda şifrelenir)</span>
            </label>
            <input
              id="new-vault-name"
              type="text"
              value={newVaultName}
              onChange={(e) => setNewVaultName(e.target.value)}
              placeholder="Örn: Aile Dijital Kasası"
              className={`w-full px-3.5 py-2 text-sm rounded-lg border ${
                nameErr ? 'border-red-500' : 'border-slate-300'
              }`}
            />
            <FieldError message={nameErr} />
          </div>
          <button
            type="submit"
            disabled={creating || !cryptoSupport.supported || !masterKeyBytes}
            className="sm:mt-6 px-5 py-2 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50 shrink-0"
          >
            {creating ? 'Oluşturuluyor...' : 'Kasa Oluştur'}
          </button>
        </div>
      </form>

      {/* Etkin Kasa Özet ve BR-10 Hazırlık Kontrol Listesi */}
      {activeVault ? (
        <>
          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  {activeVaultUnlocked?.ad || `Kasa ${activeVault.kisaKod}`}
                </h2>
                <p className="text-xs text-slate-600">
                  Kısa Kimlik: <span className="font-mono font-semibold">{activeVault.kisaKod}</span> • Anahtar
                  Sürümü: <span className="font-mono">v{activeVault.anahtarSurumu}</span> • Sonraki Yaşam Kanıtı:{' '}
                  <span className="font-medium">{activeVault.sonrakiSonTarihIstanbul}</span>
                </p>
              </div>
              <StatusBadge status={activeVault.durum} />
            </div>

            {isLocked && (
              <AlertBanner
                type="warning"
                message="Kasa kilitli (ONAY SÜRECİNDE veya TALEBE AÇIK). Varlık, mirasçı, yetki, parça veya aralık değişikliği için önce Yaşam Kanıtı sayfasından onay verin."
              />
            )}

            {/* BR-10: Kasanın HAZIR olması için 3 koşul */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
              <ChecklistItem
                done={activeVault.varlikSayisi >= 1}
                label={`En az 1 varlık (${activeVault.varlikSayisi})`}
                to="/sahip/varlik-ekle"
              />
              <ChecklistItem
                done={activeVault.aktifMirasciSayisi >= 1}
                label={`En az 1 AKTİF mirasçı (${activeVault.aktifMirasciSayisi})`}
                to="/sahip/mirascilar"
              />
              <ChecklistItem
                done={
                  activeVault.parcaSayisi > 0 &&
                  activeVault.dagitilanParcaSayisi === activeVault.parcaSayisi
                }
                label={`Tüm parçalar teslim edildi (${activeVault.dagitilanParcaSayisi}/${activeVault.parcaSayisi || 0})`}
                to="/sahip/guvenilir-kisiler"
              />
            </div>
          </div>

          {/* Varlıklar Listesi */}
          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Kasaya Kayıtlı Varlıklar</h3>
              <span className="text-xs text-slate-500">{assets.length} varlık</span>
            </div>

            {loadingAssets ? (
              <p className="text-sm text-slate-600">Varlıklar tarayıcıda çözülüyor...</p>
            ) : assets.length === 0 ? (
              // Tablo 4.4 A4: Boş kasa mesajı
              <div className="p-6 text-center rounded-lg bg-slate-50 border border-dashed border-slate-300 space-y-2">
                <Lock className="w-6 h-6 text-slate-400 mx-auto" aria-hidden="true" />
                <p className="text-sm font-medium text-slate-700">Bu kasada henüz varlık yok.</p>
                <p className="text-xs text-slate-500">
                  En az bir varlık eklenene kadar kasa TASLAK kalır ve yaşam kanıtı zamanlayıcısı tarafından taranmaz.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {assets.map((asset) => {
                  const revealed = Boolean(revealedIds[asset.varlikNo]);
                  return (
                    <div key={asset.varlikNo} className="py-4 flex flex-col gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="px-2 py-0.5 text-xs font-semibold rounded bg-brand-50 text-brand-900 border border-brand-200">
                            {tr.assetTypes[asset.tur] || asset.tur}
                          </span>
                          <span className="font-semibold text-sm text-slate-900 truncate">
                            {asset.baslik}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-slate-500">{asset.eklenmeZamaniIstanbul}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedIds((prev) => ({ ...prev, [asset.varlikNo]: !prev[asset.varlikNo] }))
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                          >
                            {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            <span>{revealed ? 'Gizle' : 'Göster'}</span>
                          </button>
                          {!isLocked && (
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(asset)}
                              className="p-1.5 text-red-700 hover:bg-red-50 rounded-md"
                              aria-label={`${asset.baslik} varlığını sil`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      {revealed && (
                        <div className="mt-2 p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1.5">
                          {asset.alanlar &&
                            Object.entries(asset.alanlar).map(([k, v]) =>
                              v ? (
                                <div key={k} className="flex flex-wrap gap-2">
                                  <span className="font-semibold text-slate-700 capitalize">{k}:</span>
                                  <span className="font-mono text-slate-900 break-all">{v}</span>
                                </div>
                              ) : null
                            )}
                          {asset.not && (
                            <div>
                              <span className="font-semibold text-slate-700">Mirasçıya not: </span>
                              <span className="text-slate-800 whitespace-pre-line">{asset.not}</span>
                            </div>
                          )}
                          {asset.dosya && (
                            <div className="pt-1">
                              <button
                                type="button"
                                onClick={() => downloadAttachment(asset.dosya)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-brand-900 bg-brand-50 border border-brand-200 rounded-md hover:bg-brand-100"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>Belgeyi İndir ({asset.dosya.ad})</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 p-8 text-center">
          <p className="text-sm text-slate-600">
            Henüz bir dijital kasanız bulunmuyor. Yukarıdan ilk kasanızı oluşturarak başlayın.
          </p>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Varlığı Sil"
        description={`"${deleteTarget?.baslik || ''}" varlığını kasadan kalıcı olarak silmek istediğinize emin misiniz? Kasada hiç varlık kalmazsa kasa TASLAK durumuna döner.`}
        confirmLabel="Sil"
        danger
        onConfirm={confirmDeleteAsset}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

function ChecklistItem({ done, label, to }) {
  return (
    <Link
      to={to}
      className={`flex items-center gap-2 p-3 rounded-lg border text-xs font-medium transition-colors ${
        done
          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
      }`}
    >
      {done ? (
        <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
      ) : (
        <Circle className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
      )}
      <span>{label}</span>
    </Link>
  );
}
