import { describe, expect, it } from 'vitest';
import { isValidEmail, normalizeEmail } from '../../src/utils/emailNormalize.js';
import { formatIstanbulDateTime } from '../../src/utils/time.js';
import { AppError } from '../../src/utils/errors.js';
import { renderEmailTemplate } from '../../src/services/mailService.js';

describe('Backend Birim Testleri (Dİ-6.1.8..6.1.11, Tablo 3.2)', () => {
  it('Dİ-6.1.11: E-postalar yerel ayardan bağımsız küçük harfle karşılaştırılır (Türkçe I/ı dönüşümü yok)', () => {
    expect(normalizeEmail('INFO@ORNEK.COM')).toBe('info@ornek.com');
    expect(normalizeEmail('  AYSE.YILMAZ@Ornek.COM  ')).toBe('ayse.yilmaz@ornek.com');
    expect(isValidEmail('INFO@ORNEK.COM')).toBe(true);
    expect(isValidEmail('gecersiz')).toBe(false);
  });

  it('Dİ-6.1.10: Zamanlar UTC saklanır, Europe/Istanbul saatiyle GG.AA.YYYY SS:DD gösterilir (23:30 UTC -> 02:30)', () => {
    const utcDate = new Date('2026-10-15T23:30:00Z');
    expect(formatIstanbulDateTime(utcDate)).toBe('16.10.2026 02:30');
  });

  it('Tablo 3.2 & NFR-5.2.11: Hata yanıtları {"kod","mesaj","olayNo"} biçiminde ve yığın izi içermez', () => {
    const err = new AppError(403, 'KASA_YETKISIZ');
    const json = err.toJSON();
    expect(Object.keys(json).sort()).toEqual(['kod', 'mesaj', 'olayNo']);
    expect(json.kod).toBe('KASA_YETKISIZ');
    expect(json.mesaj).toContain('yetkiniz bulunmuyor');
    expect(json.stack).toBeUndefined();
  });

  it('Dİ-6.1.8 & Dİ-6.1.9: Mirasçı ve güvenilir kişi ilk e-postaları kim tarafından kaydedildiği ve aydınlatma bağlantısını içerir', () => {
    const heirMail = renderEmailTemplate('MIRASCI_BILGILENDIRME', {
      sahipEposta: 'mehmet@ornek.com',
      kisaKod: 'DM1-7QK2',
    });
    expect(heirMail.text).toContain('mehmet@ornek.com');
    expect(heirMail.text).toContain('/aydinlatma');
    expect(heirMail.text).toContain('vasiyetname');

    const gkMail = renderEmailTemplate('GUVENILIR_KISI_BILGILENDIRME', {
      sahipEposta: 'mehmet@ornek.com',
      kisaKod: 'DM1-7QK2',
    });
    expect(gkMail.text).toContain('mehmet@ornek.com');
    expect(gkMail.text).toContain('/aydinlatma');
    expect(gkMail.text).toContain('e-posta ile gönderilmez');
  });
});
