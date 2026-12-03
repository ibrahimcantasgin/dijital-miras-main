import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { appPool } from '../config/db.js';
import { AppError } from '../utils/errors.js';

export const SESSION_COOKIE_NAME = 'dm_session';

export function getIdleTimeoutMs(rol) {
  const mins = rol === 'KASA_SAHIBI' ? env.ownerIdleTimeoutMinutes : env.otherIdleTimeoutMinutes;
  return mins * 60 * 1000;
}

export function issueSessionCookie(res, payload) {
  const nowSec = Math.floor(Date.now() / 1000);
  const idleMs = getIdleTimeoutMs(payload.rol);
  const maxAgeSec = Math.floor(idleMs / 1000);

  const token = jwt.sign(
    {
      ...payload,
      lastActivity: Date.now(),
      iat: nowSec,
    },
    env.jwtSecret,
    { expiresIn: maxAgeSec }
  );

  // Tablo 3.2 & NFR-5.2.1: HttpOnly, Secure, SameSite=Strict çerez
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: 'strict',
    maxAge: idleMs,
    path: '/',
  });

  return token;
}

export function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: 'strict',
    path: '/',
  });
}

/**
 * Kimlik doğrulama ve hareketsizlik süresi denetimi (NFR-5.2.1).
 */
export async function requireAuth(req, res, next) {
  try {
    const token = req.cookies?.[SESSION_COOKIE_NAME];
    if (!token) {
      throw new AppError(401, 'OTURUM_GEREKLI');
    }

    let decoded;
    try {
      decoded = jwt.verify(token, env.jwtSecret);
    } catch (err) {
      clearSessionCookie(res);
      if (err?.name === 'TokenExpiredError') {
        throw new AppError(401, 'OTURUM_SURESI_DOLDU');
      }
      throw new AppError(401, 'OTURUM_GEREKLI');
    }

    // Hareketsizlik süresi (30 dk sahip, 15 dk diğerleri)
    const idleMs = getIdleTimeoutMs(decoded.rol);
    if (!decoded.lastActivity || Date.now() - decoded.lastActivity > idleMs) {
      clearSessionCookie(res);
      throw new AppError(401, 'OTURUM_SURESI_DOLDU');
    }

    // Parolalı kullanıcılar (KASA_SAHIBI / SISTEM_YONETICISI) için oturum sürümü denetimi (UC-08)
    if (decoded.rol === 'KASA_SAHIBI' || decoded.rol === 'SISTEM_YONETICISI') {
      const { rows } = await appPool.query(
        `SELECT kullanici_no, eposta, rol, durum, oturum_surumu
         FROM kullanici
         WHERE kullanici_no = $1`,
        [decoded.kullaniciNo]
      );
      if (rows.length === 0 || rows[0].durum !== 'ETKIN') {
        clearSessionCookie(res);
        throw new AppError(401, 'OTURUM_GEREKLI');
      }
      if (rows[0].oturum_surumu !== decoded.oturumSurumu) {
        clearSessionCookie(res);
        throw new AppError(401, 'OTURUM_SURESI_DOLDU');
      }
      req.user = {
        rol: rows[0].rol,
        kullaniciNo: rows[0].kullanici_no,
        eposta: rows[0].eposta,
        oturumSurumu: rows[0].oturum_surumu,
      };
    } else if (decoded.rol === 'MIRASCI' || decoded.rol === 'GUVENILIR_KISI') {
      req.user = {
        rol: decoded.rol,
        eposta: decoded.eposta,
        authMethod: 'OTP',
      };
    } else {
      clearSessionCookie(res);
      throw new AppError(401, 'OTURUM_GEREKLI');
    }

    // Sliding session: geçerli etkinlikte çerez süresini yenile
    issueSessionCookie(res, req.user);
    return next();
  } catch (err) {
    return next(err);
  }
}
