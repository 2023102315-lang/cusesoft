import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'production';
process.env.SESSION_SECRET = 'mail-seo-test-session-secret-at-least-32';
process.env.RESEND_API_KEY = '';
process.env.MAIL_FROM = '';
const { config } = await import('../server/config.js');
const { sendMail } = await import('../server/mailer.js');
const { buildHomeSeo, buildProductMeta, buildSitemapXml, serializeJsonLd } = await import('../server/seo/seo.js');

test('production never exposes OTP or silently stores unsent mail', async () => {
  assert.equal(config.devMode, false);
  assert.equal(config.exposeOtp, false);
  await assert.rejects(sendMail({ to: 'buyer@example.test', subject: 'Test', html: 'Test' }), /RESEND_API_KEY/);
});

test('Resend request, acceptance and provider failure', async () => {
  const originalFetch = globalThis.fetch;
  config.mailerConfigured = true;
  config.resendApiKey = 're_test';
  config.mailFrom = 'Store <mail@example.test>';
  config.mailReplyTo = 'support@example.test';
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'https://api.resend.com/emails');
      assert.equal(options.headers.Authorization, 'Bearer re_test');
      const body = JSON.parse(options.body);
      assert.deepEqual(body.to, ['buyer@example.test']);
      assert.equal(body.reply_to, 'support@example.test');
      assert.equal(body.meta, undefined);
      return Response.json({ id: 'mail-id' });
    };
    assert.deepEqual(await sendMail({ to: 'buyer@example.test', subject: 'Test', html: 'Test', meta: { code: 'secret' } }), { delivered: true, messageId: 'mail-id' });
    globalThis.fetch = async () => Response.json({ message: 'private provider detail' }, { status: 403 });
    await assert.rejects(sendMail({ to: 'buyer@example.test' }), /HTTP 403/);
    globalThis.fetch = async () => { throw new Error('network failure'); };
    await assert.rejects(sendMail({ to: 'buyer@example.test' }), /network failure/);
  } finally {
    globalThis.fetch = originalFetch;
    config.mailerConfigured = false;
  }
});

test('SEO uses public URLs and safely embeds catalog text in JSON-LD', () => {
  config.appUrl = 'https://cusesoft.net.pe';
  const product = { id: 'curso & uno', name: '</script><script>bad</script>', price: 12, rating: 5, reviews: 100 };
  const meta = buildProductMeta(product);
  assert.equal(meta.canonicalUrl, 'https://cusesoft.net.pe/producto/curso%20%26%20uno');
  assert.equal(meta.jsonLd.includes('</script>'), false);
  assert.equal(JSON.parse(meta.jsonLd).name, product.name);
  assert.equal(JSON.parse(meta.jsonLd).aggregateRating, undefined);
  assert.equal(JSON.parse(serializeJsonLd({ value: '<' })).value, '<');
  assert.match(buildHomeSeo([product]), /rel="canonical" href="https:\/\/cusesoft.net.pe\/"/);
  assert.match(buildSitemapXml([product]), /curso%20%26%20uno/);
  assert.equal(buildSitemapXml([product]).includes('lastmod'), false);
});
