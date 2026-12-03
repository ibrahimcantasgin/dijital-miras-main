import crypto from 'node:crypto';

// Karışabilecek karakterler (0/O, 1/I/L) hariç 32 karakterli alfabe
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/**
 * Benzersiz kasa kısa kimliği üretir: örn. "DM1-7QK2" (Şekil 3.6)
 */
export function generateVaultShortCode() {
  const bytes = crypto.randomBytes(4);
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    suffix += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return `DM1-${suffix}`;
}
