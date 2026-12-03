import { argon2id } from 'hash-wasm';
import { base64ToBytes, bytesToBase64 } from './encoding.js';

/**
 * BK-04 & Tablo 2.2: Argon2id v1.3 parametreleri.
 * 32 MiB bellek + 3 iterasyon: modern tarayıcı/WASM üzerinde ~200–700 ms (hedef <= 2 s),
 * aynı zamanda GPU kaba kuvvet saldırılarına bellek-zorlu direnç sağlar.
 */
export const CLIENT_ARGON2_PARAMS = {
  parallelism: 1,
  iterations: 3,
  memorySize: 32768, // 32 MiB
};

export function generateSaltBytes(length = 16) {
  const salt = new Uint8Array(length);
  globalThis.crypto.getRandomValues(salt);
  return salt;
}

export function generateSaltBase64() {
  return bytesToBase64(generateSaltBytes(16));
}

/**
 * FR-4.1.2 & FR-4.1.3:
 * Ana paroladan (en az 12 karakter) tarayıcıda Argon2id ile 64 bayt anahtar malzemesi türetir:
 *  - İlk 32 bayt: masterKey (YALNIZ tarayıcı belleğinde kalır, kasa anahtarlarını sarmalar)
 *  - Son 32 bayt: authVerifier (Base64 olarak sunucuya gönderilir; düz parola sunucuya ASLA gitmez!)
 */
export async function deriveMasterCredentials(masterPassword, saltBase64, params = CLIENT_ARGON2_PARAMS) {
  if (typeof masterPassword !== 'string' || masterPassword.length < 12) {
    throw new Error('Ana parola en az 12 karakter olmalıdır.');
  }
  const salt = base64ToBytes(saltBase64);
  if (salt.length < 16) {
    throw new Error('Geçersiz KDF tuzu.');
  }

  const derived = await argon2id({
    password: masterPassword,
    salt,
    parallelism: params.parallelism,
    iterations: params.iterations,
    memorySize: params.memorySize,
    hashLength: 64,
    outputType: 'binary',
  });

  const masterKeyBytes = derived.slice(0, 32);
  const authVerifierBytes = derived.slice(32, 64);

  return {
    masterKeyBytes,
    authVerifier: bytesToBase64(authVerifierBytes),
  };
}

/**
 * FR-4.7.6 & FR-4.9.3:
 * Mirasçının talep parolasından RSA-OAEP özel anahtarını sarmalamak/açmak için
 * 32 baytlık AES-256 anahtarı türetir (düz talep parolası sunucuya ASLA gitmez!).
 */
export async function deriveClaimWrapKey(claimPassword, saltBytes, params = CLIENT_ARGON2_PARAMS) {
  if (typeof claimPassword !== 'string' || claimPassword.length < 12) {
    throw new Error('Talep parolası en az 12 karakter olmalıdır.');
  }
  return argon2id({
    password: claimPassword,
    salt: saltBytes,
    parallelism: params.parallelism,
    iterations: params.iterations,
    memorySize: params.memorySize,
    hashLength: 32,
    outputType: 'binary',
  });
}
