const API_BASE = '/api';

export class ApiError extends Error {
  constructor(status, kod, mesaj, olayNo) {
    super(mesaj || 'İşlem sırasında bir hata oluştu.');
    this.status = status;
    this.kod = kod || 'GENEL_HATA';
    this.olayNo = olayNo || null;
  }
}

export async function apiRequest(path, { method = 'GET', body, headers = {} } = {}) {
  const opts = {
    method,
    credentials: 'include',
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, opts);
  } catch {
    throw new ApiError(0, 'AG_HATASI', 'Bağlantı kesildi; işlem tamamlanamadı. Lütfen tekrar deneyin.');
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.kod || 'GENEL_HATA',
      data?.mesaj || 'İşlem sırasında bir hata oluştu. Lütfen tekrar deneyin.',
      data?.olayNo
    );
  }

  return data;
}
