-- ============================================================================
-- Dijital Miras: Başlangıç Verileri (KVKK Aydınlatma Metni v1.0 — KB-6, Dİ-6.1.6)
-- ============================================================================

INSERT INTO aydinlatma_metni (metin_surumu, baslik, icerik, etkin)
VALUES (
  '1.0',
  '6698 Sayılı KVKK Kapsamında Aydınlatma Metni (Sürüm 1.0)',
  E'Dijital Miras: Sıfır Bilgi Dijital Miras Kasası platformu olarak kişisel verilerinizin güvenliğine en üst düzeyde önem veriyoruz.\n\n'
  '1. İşlenen Kişisel Veriler:\n'
  'Sistem sıfır bilgi (Zero-Knowledge) mimarisi ile çalışır. Sunucuda düz metin olarak yalnızca bildirim ve kimlik doğrulama için gerekli e-posta adresiniz, kasa/süreç/talep durum üst verileri ve içeriksiz denetim kayıtları işlenir. Varlık içerikleriniz, kasa adlarınız, mirasçı ve güvenilir kişi ad-soyadları ile anahtar parçaları yalnızca tarayıcınızda AES-256-GCM ile şifrelenir; sunucuya ve yöneticilere düz metin olarak hiçbir zaman ulaşmaz.\n\n'
  '2. İşleme Amacı ve Hukuki Sebep:\n'
  'E-posta adresiniz; hesap doğrulama, yaşam kanıtı hatırlatmaları, miras erişim süreci bildirimleri ve tek kullanımlık giriş kodlarının (OTP) iletilmesi amacıyla 6698 sayılı KVKK m. 5/1 kapsamında açık rızanıza dayanarak işlenir.\n\n'
  '3. Hukuki Uyarı (Önemli):\n'
  'Bu platform Türk Medeni Kanunu (TMK m. 599) kapsamındaki yasal vasiyetname yerine geçmez, resmi ölüm tespiti yapmaz ve mirasçılık belgesi düzenlemez. Platformdaki "Mirasçı" tanımı yalnızca kasa sahibinin dijital verilerine erişim için belirlediği alıcıyı ifade eder.\n\n'
  '4. Ana Parola ve Kurtarma Sorumluluğu:\n'
  'Ana parolanız ve mirasçı talep parolanız sunucuya gönderilmez ve kurtarılamaz. Parolanızın unutulması veya eşik sayıda (K) anahtar parçasının kaybedilmesi halinde kasa içeriğine erişilemez.',
  TRUE
)
ON CONFLICT (metin_surumu) DO NOTHING;
