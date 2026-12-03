import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  concatBytes,
  utf8ToBytes,
} from './encoding.js';

// FR-4.2.4: Varlık üst sınırı = 1 MB (1.048.576 bayt)
export const MAX_ASSET_PLAINTEXT_BYTES = 1_048_576;
export const AES_GCM_IV_BYTES = 12; // FR-4.2.3: 96-bit rastgele IV

function getSubtle() {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    throw new Error('Tarayıcınız Web Crypto API (crypto.subtle) desteklemiyor.');
  }
  return globalThis.crypto.subtle;
}

export function generateRandomIv() {
  const iv = new Uint8Array(AES_GCM_IV_BYTES);
  globalThis.crypto.getRandomValues(iv);
  return iv;
}

/**
 * FR-4.2.1: Tarayıcıda 256-bit (32 bayt) rastgele kasa anahtarı üretir.
 */
export function generateVaultKeyBytes() {
  const key = new Uint8Array(32);
  globalThis.crypto.getRandomValues(key);
  return key;
}

export async function importAesGcmKey(rawKeyBytes, usages = ['encrypt', 'decrypt']) {
  return getSubtle().importKey('raw', rawKeyBytes, { name: 'AES-GCM', length: 256 }, false, usages);
}

/**
 * Kompakt şifreleme (kasa adı, mirasçı/güvenilir kişi adı, kasa anahtarı sarmalama):
 * Çıktı: Base64(12B IV || AES-256-GCM ciphertext+tag)
 */
export async function encryptBytesCompact(rawKeyBytes, plaintextBytes) {
  const key = await importAesGcmKey(rawKeyBytes, ['encrypt']);
  const iv = generateRandomIv();
  const encrypted = new Uint8Array(
    await getSubtle().encrypt({ name: 'AES-GCM', iv }, key, plaintextBytes)
  );
  return bytesToBase64(concatBytes(iv, encrypted));
}

export async function decryptBytesCompact(rawKeyBytes, compactBase64) {
  const combined = base64ToBytes(compactBase64);
  if (combined.length < AES_GCM_IV_BYTES + 16) {
    throw new Error('Şifreli veri bozuk veya eksik.');
  }
  const iv = combined.slice(0, AES_GCM_IV_BYTES);
  const ciphertext = combined.slice(AES_GCM_IV_BYTES);
  const key = await importAesGcmKey(rawKeyBytes, ['decrypt']);
  const decrypted = await getSubtle().decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  return new Uint8Array(decrypted);
}

export async function encryptTextCompact(rawKeyBytes, text) {
  return encryptBytesCompact(rawKeyBytes, utf8ToBytes(text));
}

export async function decryptTextCompact(rawKeyBytes, compactBase64) {
  const plain = await decryptBytesCompact(rawKeyBytes, compactBase64);
  return bytesToUtf8(plain);
}

/**
 * FR-4.2.1 & FR-4.6.4: 256-bit kasa anahtarını masterKey ile sarmalar/açar.
 */
export async function wrapVaultKey(masterKeyBytes, vaultKeyBytes) {
  return encryptBytesCompact(masterKeyBytes, vaultKeyBytes);
}

export async function unwrapVaultKey(masterKeyBytes, wrappedVaultKeyBase64) {
  return decryptBytesCompact(masterKeyBytes, wrappedVaultKeyBase64);
}

/**
 * FR-4.2.2, FR-4.2.3, FR-4.2.4, Dİ-6.1.9:
 * Varlık nesnesini ({ tur, baslik, alanlar, not, dosya? }) yeni 96-bit rastgele IV ile
 * AES-256-GCM şifreler. Düz boyut > 1 MB ise şifrelemeyi BAŞLATMAZ!
 */
export async function encryptAsset(vaultKeyBytes, assetPayload) {
  const serialized = JSON.stringify(assetPayload);
  const plaintextBytes = utf8ToBytes(serialized);

  // FR-4.2.4: 1 MB üstü varlıkta şifreleme başlatılmaz
  if (plaintextBytes.length > MAX_ASSET_PLAINTEXT_BYTES) {
    throw new Error('Varlık boyutu en fazla 1 MB olabilir.');
  }

  const key = await importAesGcmKey(vaultKeyBytes, ['encrypt']);
  const iv = generateRandomIv();
  const ciphertext = new Uint8Array(
    await getSubtle().encrypt({ name: 'AES-GCM', iv }, key, plaintextBytes)
  );

  return {
    iv: bytesToBase64(iv),
    sifreliIcerik: bytesToBase64(ciphertext),
    duzBoyut: plaintextBytes.length,
  };
}

/**
 * FR-4.9.7 & NFR-5.1.2:
 * Şifreli varlığı AES-256-GCM ile çözer. Baytı değişmiş veya bütünlüğü bozulmuş
 * varlıkta Web Crypto GCM doğrulaması hata fırlatır ve içerik gösterilmez!
 */
export async function decryptAsset(vaultKeyBytes, ivBase64, sifreliIcerikBase64) {
  const iv = base64ToBytes(ivBase64);
  if (iv.length !== AES_GCM_IV_BYTES) {
    throw new Error('Geçersiz IV uzunluğu.');
  }
  const ciphertext = base64ToBytes(sifreliIcerikBase64);
  const key = await importAesGcmKey(vaultKeyBytes, ['decrypt']);
  const plainBuf = await getSubtle().decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  return JSON.parse(bytesToUtf8(new Uint8Array(plainBuf)));
}
