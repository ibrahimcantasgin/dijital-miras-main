/**
 * Sıfır Bilgi Uygulama Günlüğü (NFR-5.2.4, NFR-5.2.11)
 * Düz içerik, parça kodu, parola, doğrulayıcı, OTP veya kişisel veri (e-posta) YAZMAZ.
 */
export const logger = {
  info(olay, meta = {}) {
    if (process.env.NODE_ENV === 'test') return;
    console.log(JSON.stringify({ seviye: 'INFO', zaman: new Date().toISOString(), olay, ...meta }));
  },
  warn(olay, meta = {}) {
    if (process.env.NODE_ENV === 'test') return;
    console.warn(JSON.stringify({ seviye: 'WARN', zaman: new Date().toISOString(), olay, ...meta }));
  },
  error(olay, meta = {}) {
    if (process.env.NODE_ENV === 'test') return;
    console.error(JSON.stringify({ seviye: 'ERROR', zaman: new Date().toISOString(), olay, ...meta }));
  },
};
