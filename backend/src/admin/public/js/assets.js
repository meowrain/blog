// Resolve content asset URLs (e.g. cover thumb `/covers/x.webp`) against the
// public blog origin, because the admin backend does not serve `public/`.
// The origin comes from `/api/meta` (`siteUrl`).

let siteOrigin = '';

export function setSiteOrigin(origin) {
  siteOrigin = String(origin || '').trim().replace(/\/+$/, '');
}

export function getSiteOrigin() {
  return siteOrigin;
}

export function resolveAssetUrl(value) {
  const url = String(value || '').trim();
  if (!url) return '';
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('/') && siteOrigin) return `${siteOrigin}${url}`;
  return url;
}
