import { describe, expect, it } from 'vitest';
import {
  buildShareCardText,
  checkWebCryptoSupport,
  combineShareCodes,
  computeCommitmentHash,
  decryptAsset,
  decryptShareForClaim,
  decryptTextCompact,
  deriveMasterCredentials,
  encryptAsset,
  encryptShareForClaim,
  encryptTextCompact,
  generateClaimKeyPair,
  generateSaltBase64,
  generateVaultKeyBytes,
  MAX_ASSET_PLAINTEXT_BYTES,
  parseShareCode,
  splitVaultKey,
  unwrapClaimPrivateKey,
  unwrapVaultKey,
  wrapVaultKey,
} from '../index.js';

function combinations(arr, k) {
  const result = [];
  function backtrack(start, current) {
    if (current.length === k) {
      result.push([...current]);
      return;
    }
    for (let i = start; i < arr.length; i += 1) {
      current.push(arr[i]);
      backtrack(i + 1, current);
      current.pop();
    }
  }
  backtrack(0, []);
  return result;
}

describe('İstemci Kriptografi Modülü (NFR-5.3.4, FR-4.2, FR-4.4, FR-4.7..4.9)', () => {
  it('FR-4.2.6: Web Crypto AES-GCM, RSA-OAEP ve SHA-256 desteğini doğrular', async () => {
    const res = await checkWebCryptoSupport();
    expect(res.supported).toBe(true);
  });

  it('FR-4.1.2 & FR-4.1.3: Argon2id ana parola türetmesi (>=12 karakter) ve anahtar sarmalama', async () => {
    const salt = generateSaltBase64();
    await expect(deriveMasterCredentials('kisa1234567', salt)).rejects.toThrow();

    const creds = await deriveMasterCredentials('Guclu!AnaParola2026', salt);
    expect(creds.masterKeyBytes).toHaveLength(32);
    expect(creds.authVerifier).not.toContain('Guclu!AnaParola2026');

    const vaultKey = generateVaultKeyBytes();
    const wrapped = await wrapVaultKey(creds.masterKeyBytes, vaultKey);
    const unwrapped = await unwrapVaultKey(creds.masterKeyBytes, wrapped);
    expect(Array.from(unwrapped)).toEqual(Array.from(vaultKey));
  });

  it('FR-4.2.2 & Dİ-6.1.9: Kanarya metni ve Türkçe karakterler AES-256-GCM sonrası korunur, şifrelide sızmaz', async () => {
    const vaultKey = generateVaultKeyBytes();
    const canary = 'KANARYA-7Q2X-ŞĞÜ';
    const turkishChars = 'ŞĞÜİÖÇ ışğüöç';

    const enc = await encryptAsset(vaultKey, {
      tur: 'not',
      baslik: canary,
      alanlar: { metin: turkishChars },
      not: `${canary} / ${turkishChars}`,
    });

    expect(enc.sifreliIcerik).not.toContain(canary);
    expect(enc.sifreliIcerik).not.toContain('ŞĞÜ');

    const dec = await decryptAsset(vaultKey, enc.iv, enc.sifreliIcerik);
    expect(dec.baslik).toBe(canary);
    expect(dec.alanlar.metin).toBe(turkishChars);
  });

  it('FR-4.2.3: 1.000 varlık şifrelemesinde yinelenen 96-bit IV sayısı 0 olmalıdır', async () => {
    const vaultKey = generateVaultKeyBytes();
    const seenIvs = new Set();
    for (let i = 0; i < 1000; i += 1) {
      const enc = await encryptAsset(vaultKey, { tur: 'not', baslik: `V-${i}` });
      seenIvs.add(enc.iv);
    }
    expect(seenIvs.size).toBe(1000);
  });

  it('FR-4.2.4: 1 MB + 1 bayt varlık için şifreleme başlatılmaz', async () => {
    const vaultKey = generateVaultKeyBytes();
    const oversized = 'A'.repeat(MAX_ASSET_PLAINTEXT_BYTES + 1);
    await expect(encryptAsset(vaultKey, { tur: 'not', baslik: 'Dev', not: oversized })).rejects.toThrow();
  });

  it('FR-4.9.7: Baytı değişmiş şifreli varlıkta GCM doğrulaması başarısız olur', async () => {
    const vaultKey = generateVaultKeyBytes();
    const enc = await encryptAsset(vaultKey, { tur: 'hesap', baslik: 'Banka' });

    const tampered = Buffer.from(enc.sifreliIcerik, 'base64');
    tampered[0] ^= 0xff;
    await expect(decryptAsset(vaultKey, enc.iv, tampered.toString('base64'))).rejects.toThrow();
  });

  it('FR-4.4.1: 2 <= K <= N <= 10 dışındaki eşik ayarları reddedilir', async () => {
    const vaultKey = generateVaultKeyBytes();
    await expect(splitVaultKey(vaultKey, 3, 1, 'DM1-7QK2', 1)).rejects.toThrow();
    await expect(splitVaultKey(vaultKey, 3, 4, 'DM1-7QK2', 1)).rejects.toThrow();
    await expect(splitVaultKey(vaultKey, 11, 3, 'DM1-7QK2', 1)).rejects.toThrow();

    const s22 = await splitVaultKey(vaultKey, 2, 2, 'DM1-7QK2', 1);
    expect(s22).toHaveLength(2);
    const s35 = await splitVaultKey(vaultKey, 5, 3, 'DM1-7QK2', 1);
    expect(s35).toHaveLength(5);
  });

  it('FR-4.4.2 & FR-4.4.3: (3/5) için tüm 3lü alt kümeler çözer, tüm 2li alt kümeler başarısız olur', async () => {
    const vaultKey = generateVaultKeyBytes();
    const encAsset = await encryptAsset(vaultKey, { tur: 'not', baslik: 'Gizli Test' });
    const shares = await splitVaultKey(vaultKey, 5, 3, 'DM1-7QK2', 1);
    const codes = shares.map((s) => s.parcaKodu);

    // Tüm C(5,3) = 10 adet 3'lü alt küme özgün kasa anahtarını verir
    for (const subset of combinations(codes, 3)) {
      const recovered = combineShareCodes(subset);
      expect(Array.from(recovered)).toEqual(Array.from(vaultKey));
      const dec = await decryptAsset(recovered, encAsset.iv, encAsset.sifreliIcerik);
      expect(dec.baslik).toBe('Gizli Test');
    }

    // Tüm C(5,2) = 10 adet 2'li alt küme özgün anahtarı vermez ve GCM çözme başarısız olur
    for (const subset of combinations(codes, 2)) {
      const wrongKey = combineShareCodes(subset);
      expect(Array.from(wrongKey)).not.toEqual(Array.from(vaultKey));
      await expect(decryptAsset(wrongKey, encAsset.iv, encAsset.sifreliIcerik)).rejects.toThrow();
    }
  });

  it('FR-4.4.5 & FR-4.4.6: Parça kartı üretimi, ayrıştırma ve SHA-256 taahhüt özeti', async () => {
    const vaultKey = generateVaultKeyBytes();
    const shares = await splitVaultKey(vaultKey, 3, 2, 'DM1-9AB4', 2);
    const cardText = buildShareCardText({
      kisaKod: 'DM1-9AB4',
      anahtarSurumu: 2,
      indeks: shares[0].indeks,
      toplamParca: 3,
      esikK: 2,
      guvenilirKisiAd: 'Elif Su',
      parcaKodu: shares[0].parcaKodu,
      taahhutOzeti: shares[0].taahhutOzeti,
    });

    expect(cardText).toContain('DM1-9AB4');
    expect(cardText).toContain('v2');
    const parsed = parseShareCode(cardText);
    expect(parsed.kisaKod).toBe('DM1-9AB4');
    expect(parsed.anahtarSurumu).toBe(2);
    expect(parsed.indeks).toBe(1);
    expect(await computeCommitmentHash(parsed.parcaKodu)).toBe(shares[0].taahhutOzeti);
  });

  it('FR-4.7.5, FR-4.7.6, FR-4.8.3, FR-4.9.3: RSA-OAEP 3072 talep anahtar çifti ve parça aktarımı', async () => {
    const claimPw = 'Mirasci!TalepParolasi2026';
    const { talepAcikAnahtari, sarmalanmisTalepOzelAnahtari } = await generateClaimKeyPair(claimPw);

    const vaultKey = generateVaultKeyBytes();
    const shares = await splitVaultKey(vaultKey, 3, 2, 'DM1-7QK2', 1);

    const encShare0 = await encryptShareForClaim(shares[0].parcaKodu, talepAcikAnahtari);
    const encShare1 = await encryptShareForClaim(shares[1].parcaKodu, talepAcikAnahtari);
    expect(encShare0).not.toContain(shares[0].parcaKodu);

    // Hatalı talep parolası reddedilir
    await expect(unwrapClaimPrivateKey(sarmalanmisTalepOzelAnahtari, 'YanlisParola1234')).rejects.toThrow();

    // Doğru talep parolasıyla aç, parçaları çöz ve birleştir
    const privKey = await unwrapClaimPrivateKey(sarmalanmisTalepOzelAnahtari, claimPw);
    const dec0 = await decryptShareForClaim(encShare0, privKey);
    const dec1 = await decryptShareForClaim(encShare1, privKey);
    expect(dec0).toBe(shares[0].parcaKodu);
    expect(dec1).toBe(shares[1].parcaKodu);

    const recoveredVaultKey = combineShareCodes([dec0, dec1]);
    const encTitle = await encryptTextCompact(vaultKey, 'Aile Kasası');
    expect(await decryptTextCompact(recoveredVaultKey, encTitle)).toBe('Aile Kasası');
  });

  it('NFR-5.1.1 & NFR-5.1.2: 10 KB metin ve ~1 MB dosya için şifreleme/çözme p95 < 500 ms', async () => {
    const vaultKey = generateVaultKeyBytes();
    const payload10KB = { tur: 'not', baslik: '10KB', not: 'X'.repeat(10 * 1024) };
    const payload900KB = { tur: 'not', baslik: '900KB', not: 'Y'.repeat(900 * 1024) };

    const encTimes = [];
    const decTimes = [];

    for (const payload of [payload10KB, payload900KB]) {
      for (let i = 0; i < 30; i += 1) {
        const t0 = performance.now();
        const enc = await encryptAsset(vaultKey, payload);
        encTimes.push(performance.now() - t0);

        const t1 = performance.now();
        await decryptAsset(vaultKey, enc.iv, enc.sifreliIcerik);
        decTimes.push(performance.now() - t1);
      }
    }

    encTimes.sort((a, b) => a - b);
    decTimes.sort((a, b) => a - b);
    const p95Enc = encTimes[Math.floor(encTimes.length * 0.95)];
    const p95Dec = decTimes[Math.floor(decTimes.length * 0.95)];

    expect(p95Enc).toBeLessThan(500);
    expect(p95Dec).toBeLessThan(500);
  });
});
