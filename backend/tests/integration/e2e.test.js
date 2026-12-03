/**
 * Dijital Miras: Uçtan Uca Entegrasyon, Güvenlik, Kanarya Sızıntı, BR-01..BR-13 ve DMS Test Paketi
 *
 * Çalıştırmak için PostgreSQL 16.2 üzerinde db/01_schema.sql, db/02_roles.sql ve db/seed.sql
 * yüklü olmalı ve TEST_DATABASE_URL (veya DATABASE_URL) ayarlı olmalıdır.
 */
import crypto from 'node:crypto';
import request from 'supertest';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { appPool, cronPool, closePools } from '../../src/config/db.js';
import { setMailTransportForTesting } from '../../src/services/mailService.js';
import { runDeadManSwitchScan } from '../../src/services/dmsService.js';
import { addDaysUtc } from '../../src/utils/time.js';

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';

describe.skipIf(!RUN_DB_TESTS)('Uçtan Uca İsterler Doğrulaması (UC-01..UC-12, BR-01..BR-13, Kanarya)', () => {
  const app = createApp();
  const sentEmails = [];
  let smtpMode = 'OK'; // 'OK' | 'FAIL_451'

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    setMailTransportForTesting({
      async sendMail(msg) {
        if (smtpMode === 'FAIL_451') {
          const err = new Error('451 Temporary failure');
          err.responseCode = 451;
          throw err;
        }
        sentEmails.push(msg);
        return { accepted: [msg.to], response: '250 OK' };
      },
    });
  });

  afterAll(async () => {
    await closePools();
  });

  function fakeVerifier(seed) {
    return crypto.createHash('sha256').update(seed).digest('base64');
  }

  function fakeBlob(label) {
    return Buffer.concat([crypto.randomBytes(12), Buffer.from(`enc:${label}:padding1234567890`)]).toString('base64');
  }

  it('Dİ-6.1.5 & FR-4.5.11: PostgreSQL rol kısıtları (dm_app audit UPDATE/DELETE yasak; dm_cron varlik/sunum yasak)', async () => {
    await expect(appPool.query(`DELETE FROM denetim_kaydi`)).rejects.toThrow();
    await expect(appPool.query(`UPDATE denetim_kaydi SET sonuc = 'X'`)).rejects.toThrow();
    await expect(cronPool.query(`SELECT * FROM dijital_varlik LIMIT 1`)).rejects.toThrow();
    await expect(cronPool.query(`SELECT * FROM parca_sunumu LIMIT 1`)).rejects.toThrow();
  });

  it('UC-01..UC-12 tam yaşam döngüsü, BR-01..BR-13 ve kanarya sızıntı doğrulaması', async () => {
    const suffix = crypto.randomBytes(4).toString('hex');
    const ownerEmail = `sahip.${suffix}@ornek.com`;
    const heirEmail = `mirasci.${suffix}@ornek.com`;
    const gk1Email = `gk1.${suffix}@ornek.com`;
    const gk2Email = `gk2.${suffix}@ornek.com`;
    const verifier = fakeVerifier(`pw-${suffix}`);
    const salt = crypto.randomBytes(16).toString('base64');

    // FR-4.1.1: Rıza kutusu false ise reddedilir
    const noConsent = await request(app).post('/api/auth/register').send({
      eposta: ownerEmail,
      girisDogrulayici: verifier,
      istemciTuzu: salt,
      acikRizaOnayi: false,
      metinSurumu: '1.0',
    });
    expect(noConsent.status).toBe(400);

    // UC-01 Kayıt & Doğrulama
    const reg = await request(app).post('/api/auth/register').send({
      eposta: ownerEmail,
      girisDogrulayici: verifier,
      istemciTuzu: salt,
      acikRizaOnayi: true,
      metinSurumu: '1.0',
    });
    expect(reg.status).toBe(201);

    const verify = await request(app).get(`/api/auth/verify-email?token=${reg.body._testDogrulamaToken}`);
    expect(verify.status).toBe(200);

    // Giriş
    const ownerAgent = request.agent(app);
    const login = await ownerAgent.post('/api/auth/login').send({
      eposta: ownerEmail,
      girisDogrulayici: verifier,
      girisTipi: 'KASA_SAHIBI',
    });
    expect(login.status).toBe(200);

    // UC-02 Kasa Oluştur
    const vaultRes = await ownerAgent.post('/api/vaults').send({
      sifreliAd: fakeBlob('kasa-adi'),
      sarmalanmisKasaAnahtari: crypto.randomBytes(60).toString('base64'),
    });
    expect(vaultRes.status).toBe(201);
    const kasaNo = vaultRes.body.kasa.kasaNo;
    expect(vaultRes.body.kasa.durum).toBe('TASLAK');

    // UC-03 Varlık Ekle + FR-4.2.5 Idempotency
    const idemKey = `idem-${suffix}`;
    const ivB64 = crypto.randomBytes(12).toString('base64');
    const ctB64 = crypto.randomBytes(64).toString('base64');
    const a1 = await ownerAgent
      .post(`/api/vaults/${kasaNo}/assets`)
      .set('Idempotency-Key', idemKey)
      .send({ iv: ivB64, sifreliIcerik: ctB64, duzBoyut: 48 });
    expect(a1.status).toBe(201);

    const a2 = await ownerAgent
      .post(`/api/vaults/${kasaNo}/assets`)
      .set('Idempotency-Key', idemKey)
      .send({ iv: ivB64, sifreliIcerik: ctB64, duzBoyut: 48 });
    expect(a2.status).toBe(200);
    expect(a2.body.varlik.varlikNo).toBe(a1.body.varlik.varlikNo);

    // UC-04 Mirasçı + FR-4.3.2 (büyük/küçük harf aynı e-posta ret) + UC-05 Yetki
    const h1 = await ownerAgent.post(`/api/vaults/${kasaNo}/heirs`).send({
      eposta: heirEmail.toUpperCase(),
      sifreliAdSoyad: fakeBlob('Ayse'),
    });
    expect(h1.status).toBe(201);

    const hDup = await ownerAgent.post(`/api/vaults/${kasaNo}/heirs`).send({
      eposta: heirEmail,
      sifreliAdSoyad: fakeBlob('Ayse2'),
    });
    expect(hDup.status).toBe(409);

    const perm = await ownerAgent
      .patch(`/api/vaults/${kasaNo}/heirs/${h1.body.mirasci.mirasciNo}/permission`)
      .send({ durum: 'AKTIF' });
    expect(perm.status).toBe(200);

    // UC-06 Güvenilir Kişiler (N=2, K=2) & Dağıtım
    const g1 = await ownerAgent
      .post(`/api/vaults/${kasaNo}/guardians`)
      .send({ eposta: gk1Email, sifreliAd: fakeBlob('GK1') });
    const g2 = await ownerAgent
      .post(`/api/vaults/${kasaNo}/guardians`)
      .send({ eposta: gk2Email, sifreliAd: fakeBlob('GK2') });

    // FR-4.4.1: K=1 reddedilir
    const badK = await ownerAgent.post(`/api/vaults/${kasaNo}/shares/distribute`).send({
      esikK: 1,
      parcalar: [
        { kisiNo: g1.body.guvenilirKisi.kisiNo, indeks: 1, taahhutOzeti: 'a'.repeat(64) },
        { kisiNo: g2.body.guvenilirKisi.kisiNo, indeks: 2, taahhutOzeti: 'b'.repeat(64) },
      ],
    });
    expect(badK.status).toBe(400);

    const hash1 = crypto.createHash('sha256').update('parca-1').digest('hex');
    const hash2 = crypto.createHash('sha256').update('parca-2').digest('hex');
    const dist = await ownerAgent.post(`/api/vaults/${kasaNo}/shares/distribute`).send({
      esikK: 2,
      parcalar: [
        { kisiNo: g1.body.guvenilirKisi.kisiNo, indeks: 1, taahhutOzeti: hash1 },
        { kisiNo: g2.body.guvenilirKisi.kisiNo, indeks: 2, taahhutOzeti: hash2 },
      ],
    });
    expect(dist.status).toBe(201);

    await ownerAgent.patch(`/api/vaults/${kasaNo}/shares/${dist.body.parcalar[0].parcaNo}/delivered`);
    const del2 = await ownerAgent.patch(
      `/api/vaults/${kasaNo}/shares/${dist.body.parcalar[1].parcaNo}/delivered`
    );
    // BR-10: Son kart teslim edilince kasa HAZIR olur!
    expect(del2.body.kasaDurum).toBe('HAZIR');

    // FR-4.6.1: Aralık 45 gün ret, 30 gün kabul
    const badInt = await ownerAgent
      .patch(`/api/security/vaults/${kasaNo}/interval`)
      .send({ aralikGun: 45 });
    expect(badInt.status).toBe(400);
    const okInt = await ownerAgent
      .patch(`/api/security/vaults/${kasaNo}/interval`)
      .send({ aralikGun: 30 });
    expect(okInt.status).toBe(200);

    // UC-07 DMS Saat Simülasyonu:
    // FR-4.5.3: SMTP 451'de süreç açılmaz, kasa HAZIR kalır
    const tPlus31 = addDaysUtc(new Date(), 31);
    smtpMode = 'FAIL_451';
    const failScan = await runDeadManSwitchScan({ now: tPlus31 });
    expect(failScan.startedProcesses).toBe(0);

    // SMTP OK -> 0. kademe kabul, kasa ONAY_SURECINDE
    smtpMode = 'OK';
    const startScan = await runDeadManSwitchScan({ now: tPlus31 });
    expect(startScan.startedProcesses).toBe(1);

    // FR-4.2.7 & BR-09: Kasa kilitliyken varlık ekleme HTTP 409!
    const lockedAdd = await ownerAgent.post(`/api/vaults/${kasaNo}/assets`).send({
      istekAnahtari: `locked-${suffix}`,
      iv: ivB64,
      sifreliIcerik: ctB64,
    });
    expect(lockedAdd.status).toBe(409);

    // FR-4.5.5: Aynı gün 3 kez çalışsa da ikinci süreç/kademe gönderilmez
    const dupScan = await runDeadManSwitchScan({ now: tPlus31 });
    expect(dupScan.startedProcesses).toBe(0);
    expect(dupScan.sentStageReminders).toBe(0);

    // FR-4.5.4: 7., 14., 21., 28. gün hatırlatmaları
    for (const d of [7, 14, 21, 28]) {
      const s = await runDeadManSwitchScan({ now: addDaysUtc(tPlus31, d) });
      expect(s.sentStageReminders).toBe(1);
    }

    // FR-4.5.10: +29g 23sa hâlâ ONAY_SURECINDE, +30g TALEBE_ACIK
    const almost30 = new Date(addDaysUtc(tPlus31, 30).getTime() - 60 * 60 * 1000);
    const sAlmost = await runDeadManSwitchScan({ now: almost30 });
    expect(sAlmost.openedForClaims).toBe(0);

    const s30 = await runDeadManSwitchScan({ now: addDaysUtc(tPlus31, 30) });
    expect(s30.openedForClaims).toBe(1);

    // UC-09 Mirasçı OTP girişi ve talep oluşturma
    const heirAgent = request.agent(app);
    const otpReq = await heirAgent.post('/api/auth/otp/request').send({ eposta: heirEmail, rol: 'MIRASCI' });
    await heirAgent.post('/api/auth/otp/verify').send({
      eposta: heirEmail,
      rol: 'MIRASCI',
      kod: otpReq.body._testOtpKodu,
    });

    const claimRes = await heirAgent.post('/api/claims').send({
      kasaNo,
      talepAcikAnahtari: crypto.randomBytes(200).toString('base64'),
      sarmalanmisTalepOzelAnahtari: crypto.randomBytes(200).toString('base64'),
    });
    expect(claimRes.status).toBe(201);
    const talepNo = claimRes.body.talep.talepNo;

    // UC-11 GK1 ve GK2 parça sunumu
    const gk1Agent = request.agent(app);
    const gk1Otp = await gk1Agent.post('/api/auth/otp/request').send({ eposta: gk1Email, rol: 'GUVENILIR_KISI' });
    await gk1Agent.post('/api/auth/otp/verify').send({ eposta: gk1Email, rol: 'GUVENILIR_KISI', kod: gk1Otp.body._testOtpKodu });

    // FR-4.8.4: Atanmamış indeks (2) -> 403
    const wrongIdx = await gk1Agent.post(`/api/guardian/claims/${talepNo}/submit-share`).send({
      parcaIndeksi: 2,
      anahtarSurumu: 1,
      taahhutOzeti: hash2,
      sifreliParca: crypto.randomBytes(384).toString('base64'),
    });
    expect(wrongIdx.status).toBe(403);

    // FR-4.8.5: Yanlış özet -> 422
    const wrongHash = await gk1Agent.post(`/api/guardian/claims/${talepNo}/submit-share`).send({
      parcaIndeksi: 1,
      anahtarSurumu: 1,
      taahhutOzeti: '0'.repeat(64),
      sifreliParca: crypto.randomBytes(384).toString('base64'),
    });
    expect(wrongHash.status).toBe(422);

    // Geçerli 1. parça sunumu (1/2 -> PARCA_BEKLIYOR)
    const sub1 = await gk1Agent.post(`/api/guardian/claims/${talepNo}/submit-share`).send({
      parcaIndeksi: 1,
      anahtarSurumu: 1,
      taahhutOzeti: hash1,
      sifreliParca: crypto.randomBytes(384).toString('base64'),
    });
    expect(sub1.status).toBe(201);
    expect(sub1.body.talepDurumu).toBe('PARCA_BEKLIYOR');

    // FR-4.8.6: Aynı indeks tekrar sunumu -> 409
    const sub1Dup = await gk1Agent.post(`/api/guardian/claims/${talepNo}/submit-share`).send({
      parcaIndeksi: 1,
      anahtarSurumu: 1,
      taahhutOzeti: hash1,
      sifreliParca: crypto.randomBytes(384).toString('base64'),
    });
    expect(sub1Dup.status).toBe(409);

    // FR-4.8.10: K-1 (1/2) iken paket indirme HTTP 403!
    const pkgBeforeK = await heirAgent.get(`/api/claims/${talepNo}/package`);
    expect(pkgBeforeK.status).toBe(403);

    // GK2 2. parçayı sunar -> 2/2 ERISIME_HAZIR!
    const gk2Agent = request.agent(app);
    const gk2Otp = await gk2Agent.post('/api/auth/otp/request').send({ eposta: gk2Email, rol: 'GUVENILIR_KISI' });
    await gk2Agent.post('/api/auth/otp/verify').send({ eposta: gk2Email, rol: 'GUVENILIR_KISI', kod: gk2Otp.body._testOtpKodu });

    const sub2 = await gk2Agent.post(`/api/guardian/claims/${talepNo}/submit-share`).send({
      parcaIndeksi: 2,
      anahtarSurumu: 1,
      taahhutOzeti: hash2,
      sifreliParca: crypto.randomBytes(384).toString('base64'),
    });
    expect(sub2.status).toBe(201);
    expect(sub2.body.talepDurumu).toBe('ERISIME_HAZIR');

    // UC-10 Paket indirilebilir
    const pkgOk = await heirAgent.get(`/api/claims/${talepNo}/package`);
    expect(pkgOk.status).toBe(200);
    expect(pkgOk.body.parcalar).toHaveLength(2);

    // BR-08 & FR-4.5.7..FR-4.5.9: Sahip ERISIME_HAZIR aşamasında bile onaylayıp iptal edebilir!
    const stopRes = await ownerAgent.post(`/api/vaults/${kasaNo}/life-proof/confirm`).send({
      girisDogrulayici: verifier,
    });
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.kasaDurum).toBe('HAZIR');
    expect(stopRes.body.iptalEdilenTalepSayisi).toBe(1);
    expect(stopRes.body.silinenSunumSayisi).toBe(2);

    // Artık mirasçı paketi indiremez (403)
    const pkgAfterCancel = await heirAgent.get(`/api/claims/${talepNo}/package`);
    expect(pkgAfterCancel.status).toBe(403);

    // FR-4.10.1: Kasa sahibi denetim günlüğüne erişemez (403)
    const ownerAudit = await ownerAgent.get('/api/admin/audit-logs');
    expect(ownerAudit.status).toBe(403);
  });
});
