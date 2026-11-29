import { config } from '../config.js';

export function buildProductMeta(product) {
  const baseUrl = config.appUrl;
  const url = `${baseUrl}/producto/${encodeURIComponent(product.id)}`;
  const image = product.cover?.startsWith('http') ? product.cover : `${baseUrl}${product.cover || '/assets/favicon.svg'}`;
  const description = String(product.description || product.tagline || product.name).slice(0, 160);

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    description,
    image,
    category: product.category,
    sku: product.id,
    brand: {
      '@type': 'Brand',
      name: config.storeName,
    },
    offers: {
      '@type': 'Offer',
      url,
      priceCurrency: 'PEN',
      price: Number(product.price || 0).toFixed(2),
      availability: 'https://schema.org/InStock',
    },
  };


  return {
    title: `${product.name}${product.category ? ` | ${product.category}` : ''} | ${config.storeName}`,
    description,
    canonicalUrl: url,
    ogImage: image,
    jsonLd: serializeJsonLd(jsonLd),
  };
}

function escapeXml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function buildSitemapXml(products) {
  const baseUrl = config.appUrl;
  const urls = [
    `  <url>\n    <loc>${escapeXml(baseUrl)}/</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>`,
    ...products.map(
      (product) =>
        `  <url>\n    <loc>${escapeXml(`${baseUrl}/producto/${encodeURIComponent(product.id)}`)}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n  </url>`,
    ),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

export function buildRobotsTxt() {
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /producto/',
    'Disallow: /admin',
    'Disallow: /api/',
    '',
    `Sitemap: ${config.appUrl}/sitemap.xml`,
    '',
  ].join('\n');
}

// JSON-LD is embedded in a script element; escape HTML delimiters.
export function serializeJsonLd(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}

export function buildHomeSeo(products) {
  const url = `${config.appUrl}/`;
  const title = `Comprar cursos y plantillas digitales en Perú | ${config.storeName}`;
  const description = `Compra cursos de programación y plantillas digitales en Perú con ${config.storeName}. Paga en soles con Yape y accede a tus archivos e instrucciones desde tu cuenta.`;
  const graph = [
    { '@type': 'Organization', '@id': `${url}#organization`, name: config.storeName, url },
    { '@type': 'WebSite', '@id': `${url}#website`, name: config.storeName, url, inLanguage: 'es-PE', publisher: { '@id': `${url}#organization` } },
    { '@type': 'ItemList', itemListElement: products.map((product, index) => ({ '@type': 'ListItem', position: index + 1, name: product.name, url: `${config.appUrl}/producto/${encodeURIComponent(product.id)}` })) },
  ];
  return `<link rel="canonical" href="${escapeXml(url)}">
<meta property="og:type" content="website">
<meta property="og:locale" content="es_PE">
<meta property="og:site_name" content="${escapeXml(config.storeName)}">
<meta property="og:title" content="${escapeXml(title)}">
<meta property="og:description" content="${escapeXml(description)}">
<meta property="og:url" content="${escapeXml(url)}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${escapeXml(title)}">
<meta name="twitter:description" content="${escapeXml(description)}">
<script type="application/ld+json">${serializeJsonLd({ '@context': 'https://schema.org', '@graph': graph })}</script>
`;
}
