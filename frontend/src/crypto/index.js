/**
 * NFR-5.3.4: İstemci tarafı tüm kriptografik işlemler TEK modülde toplanmıştır.
 * Sunucuda hiçbir şifre çözme kodu yoktur (Tablo 2.3).
 */
export * from './encoding.js';
export * from './kdf.js';
export * from './aes.js';
export * from './shamir.js';
export * from './rsa.js';

/**
 * FR-4.2.6: Tarayıcının Web Crypto API'de AES-GCM, RSA-OAEP ve SHA-256 desteğini doğrular.
 * Destek yoksa kasa, varlık, parça ve görüntüleme işlemleri başlatılmaz; sunucu tarafı
 * şifrelemeye ASLA geçilmez (Tablo 2.4).
 */
export async function checkWebCryptoSupport() {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle || typeof globalThis.crypto?.getRandomValues !== 'function') {
      return { supported: false, reason: 'Web Crypto API (crypto.subtle) kullanılamıyor.' };
    }

    // 1. SHA-256 testi
    await subtle.digest('SHA-256', new Uint8Array([1, 2, 3]));

    // 2. AES-256-GCM testi
    const aesKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    const iv = new Uint8Array(12);
    globalThis.crypto.getRandomValues(iv);
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, new Uint8Array([42]));
    await subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ct);

    // 3. RSA-OAEP + SHA-256 yetenek testi (hızlı 1024-bit yetenek sondası; gerçek kullanım 3072-bit)
    await subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 1024,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      false,
      ['encrypt', 'decrypt']
    );

    return { supported: true, reason: null };
  } catch {
    return {
      supported: false,
      reason: 'Tarayıcınız AES-GCM, RSA-OAEP veya SHA-256 işlemlerini desteklemiyor. Güncel bir tarayıcı (Chrome 120+, Firefox 120+, Edge 120+, Safari 17+) ve HTTPS bağlantısı kullanın.',
    };
  }
}
