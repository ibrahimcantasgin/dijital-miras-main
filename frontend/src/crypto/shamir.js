import secrets from 'secrets.js-grempe';
import { bytesToHex, hexToBytes, utf8ToBytes } from './encoding.js';

// Parça kodu biçimi (Şekil 3.6 & FR-4.4.6):
// DM1-<4karakterKasaKodu>-v<surum>-<2haneliIndeks>-<shamirHex>
// Örn: DM1-7QK2-v1-01-801a4f...
const SHARE_CODE_RE = /^(DM1-[A-Z0-9]{4})-v(\d+)-(\d{2})-([0-9a-f]+)$/i;

/**
 * FR-4.4.5: Parça kodunun SHA-256 taahhüt özetini tarayıcıda hesaplar.
 */
export async function computeCommitmentHash(shareCode) {
  const normalized = shareCode.trim();
  const digest = await globalThis.crypto.subtle.digest('SHA-256', utf8ToBytes(normalized));
  return bytesToHex(new Uint8Array(digest));
}

/**
 * FR-4.4.1, FR-4.4.2, FR-4.4.3, FR-4.4.5, FR-4.4.6:
 * 256-bit kasa anahtarını tarayıcıda Shamir Secret Sharing ile N parçaya böler (2 <= K <= N <= 10).
 * Her parça için kasa kısa kimliği, sürüm, indeks, parça kodu ve SHA-256 taahhüt özeti üretir.
 */
export async function splitVaultKey(vaultKeyBytes, totalSharesN, thresholdK, kisaKod, anahtarSurumu) {
  if (
    !Number.isInteger(thresholdK) ||
    !Number.isInteger(totalSharesN) ||
    thresholdK < 2 ||
    thresholdK > totalSharesN ||
    totalSharesN > 10
  ) {
    throw new Error('Eşik değeri 2 ≤ K ≤ N ≤ 10 koşulunu sağlamalıdır.');
  }
  if (!(vaultKeyBytes instanceof Uint8Array) || vaultKeyBytes.length !== 32) {
    throw new Error('Kasa anahtarı 256 bit (32 bayt) olmalıdır.');
  }

  const keyHex = bytesToHex(vaultKeyBytes);
  const rawShares = secrets.share(keyHex, totalSharesN, thresholdK);

  const results = [];
  for (let i = 0; i < rawShares.length; i += 1) {
    const indeks = i + 1;
    const paddedIndex = String(indeks).padStart(2, '0');
    const parcaKodu = `${kisaKod}-v${anahtarSurumu}-${paddedIndex}-${rawShares[i]}`;
    const taahhutOzeti = await computeCommitmentHash(parcaKodu);

    results.push({
      indeks,
      kisaKod,
      anahtarSurumu,
      parcaKodu,
      taahhutOzeti,
    });
  }

  return results;
}

/**
 * Parça kodunu veya parça kartı dosyasının içeriğini ayrıştırır (UC-11).
 */
export function parseShareCode(rawInput) {
  if (typeof rawInput !== 'string') return null;
  // Eğer tam kart dosyası yüklendiyse "PARCA_KODU:" satırını veya eşleşen kodu bul
  const trimmed = rawInput.trim();
  let candidate = trimmed;

  const lineMatch = trimmed.match(/PARCA_KODU:\s*([^\s\r\n]+)/i);
  if (lineMatch) {
    candidate = lineMatch[1].trim();
  }

  const match = candidate.match(SHARE_CODE_RE);
  if (!match) return null;

  return {
    parcaKodu: candidate,
    kisaKod: match[1].toUpperCase(),
    anahtarSurumu: Number(match[2]),
    indeks: Number(match[3]),
    hamParcaHex: match[4].toLowerCase(),
  };
}

/**
 * FR-4.9.5: Doğrulanmış >= K farklı parçadan özgün 256-bit kasa anahtarını yeniden oluşturur.
 */
export function combineShareCodes(shareCodes) {
  if (!Array.isArray(shareCodes) || shareCodes.length < 2) {
    throw new Error('Birleştirme için en az 2 farklı parça gereklidir.');
  }
  const hamShares = [];
  const seenIndices = new Set();

  for (const code of shareCodes) {
    const parsed = parseShareCode(code);
    if (!parsed) throw new Error('Geçersiz parça kodu biçimi.');
    if (seenIndices.has(parsed.indeks)) continue;
    seenIndices.add(parsed.indeks);
    hamShares.push(parsed.hamParcaHex);
  }

  const combinedHex = secrets.combine(hamShares);
  // secrets.js-grempe 64 hex karakter (32 bayt) döndürmelidir
  const paddedHex = combinedHex.padStart(64, '0');
  if (paddedHex.length !== 64) {
    throw new Error('Kasa anahtarı birleştirilemedi.');
  }
  return hexToBytes(paddedHex);
}

/**
 * FR-4.4.6: İndirilebilir ve tekrar dosya yüklemeyle okunabilir Parça Kartı belgesi üretir.
 */
export function buildShareCardText({ kisaKod, anahtarSurumu, indeks, toplamParca, esikK, guvenilirKisiAd, parcaKodu, taahhutOzeti }) {
  return [
    '============================================================',
    'DİJİTAL MİRAS — ANAHTAR PARÇASI KARTI (GİZLİ BELGE)',
    '============================================================',
    `Kasa Kısa Kimliği : ${kisaKod}`,
    `Anahtar Sürümü    : v${anahtarSurumu}`,
    `Parça İndeksi     : ${String(indeks).padStart(2, '0')} / ${toplamParca} (Eşik: ${esikK})`,
    `Güvenilir Kişi    : ${guvenilirKisiAd}`,
    `Taahhüt Özeti     : ${taahhutOzeti}`,
    '------------------------------------------------------------',
    `PARCA_KODU: ${parcaKodu}`,
    '------------------------------------------------------------',
    'UYARI: Bu parça tek başına kasayı açamaz. Kartı güvenli bir',
    'ortamda saklayın ve yalnızca Dijital Miras Güvenilir Kişi',
    'Portalındaki açık miras erişim talebinde sunun.',
    '============================================================',
    '',
  ].join('\n');
}
