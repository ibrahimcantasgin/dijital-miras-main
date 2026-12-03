import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  concatBytes,
  utf8ToBytes,
} from './encoding.js';
import { decryptBytesCompact, encryptBytesCompact } from './aes.js';
import { deriveClaimWrapKey, generateSaltBytes } from './kdf.js';

// BK-01: Talep anahtar çifti RSA-OAEP 3072 (SHA-256)
export const CLAIM_RSA_PARAMS = {
  name: 'RSA-OAEP',
  modulusLength: 3072,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
};

function getSubtle() {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    throw new Error('Tarayıcınız Web Crypto API desteklemiyor.');
  }
  return globalThis.crypto.subtle;
}

/**
 * FR-4.7.5 & FR-4.7.6:
 * Mirasçının tarayıcısında RSA-OAEP 3072 anahtar çifti üretir.
 * Özel anahtar PKCS#8 olarak dışa aktarılır ve talep parolasından Argon2id ile türetilen
 * anahtarla AES-256-GCM sarmalanır. Çıktı: 16B salt || 12B IV || ciphertext+tag.
 * Düz özel anahtar ve talep parolası sunucuya ASLA gönderilmez!
 */
export async function generateClaimKeyPair(claimPassword) {
  const subtle = getSubtle();
  const keyPair = await subtle.generateKey(CLAIM_RSA_PARAMS, true, ['encrypt', 'decrypt']);

  const spkiBytes = new Uint8Array(await subtle.exportKey('spki', keyPair.publicKey));
  const pkcs8Bytes = new Uint8Array(await subtle.exportKey('pkcs8', keyPair.privateKey));

  const salt = generateSaltBytes(16);
  const wrapKey = await deriveClaimWrapKey(claimPassword, salt);
  const wrappedCompactB64 = await encryptBytesCompact(wrapKey, pkcs8Bytes);
  const wrappedCompactBytes = base64ToBytes(wrappedCompactB64);

  return {
    talepAcikAnahtari: bytesToBase64(spkiBytes),
    sarmalanmisTalepOzelAnahtari: bytesToBase64(concatBytes(salt, wrappedCompactBytes)),
  };
}

/**
 * FR-4.9.3:
 * Sarmalanmış talep özel anahtarını mirasçının tarayıcısında talep parolasıyla açar.
 */
export async function unwrapClaimPrivateKey(sarmalanmisOzelAnahtarB64, claimPassword) {
  const combined = base64ToBytes(sarmalanmisOzelAnahtarB64);
  if (combined.length < 16 + 12 + 16) {
    throw new Error('Sarmalanmış talep anahtarı bozuk.');
  }
  const salt = combined.slice(0, 16);
  const wrappedCompactB64 = bytesToBase64(combined.slice(16));

  const wrapKey = await deriveClaimWrapKey(claimPassword, salt);
  let pkcs8Bytes;
  try {
    pkcs8Bytes = await decryptBytesCompact(wrapKey, wrappedCompactB64);
  } catch {
    throw new Error('Talep parolası hatalı.');
  }

  return getSubtle().importKey(
    'pkcs8',
    pkcs8Bytes,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['decrypt']
  );
}

/**
 * FR-4.8.3:
 * Güvenilir kişinin parçasını talebin RSA-OAEP 3072 açık anahtarıyla şifreler.
 * Düz parça kodu sunucuya ASLA gönderilmez!
 */
export async function encryptShareForClaim(shareCode, publicKeySpkiB64) {
  const subtle = getSubtle();
  const spkiBytes = base64ToBytes(publicKeySpkiB64);
  const publicKey = await subtle.importKey(
    'spki',
    spkiBytes,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt']
  );

  const encrypted = await subtle.encrypt(
    { name: 'RSA-OAEP' },
    publicKey,
    utf8ToBytes(shareCode.trim())
  );
  return bytesToBase64(new Uint8Array(encrypted));
}

/**
 * UC-10 Adım 2:
 * Mirasçının açılmış talep özel anahtarıyla şifreli parçayı çözer.
 */
export async function decryptShareForClaim(sifreliParcaB64, claimPrivateKey) {
  const encryptedBytes = base64ToBytes(sifreliParcaB64);
  const plainBuf = await getSubtle().decrypt(
    { name: 'RSA-OAEP' },
    claimPrivateKey,
    encryptedBytes
  );
  return bytesToUtf8(new Uint8Array(plainBuf));
}
