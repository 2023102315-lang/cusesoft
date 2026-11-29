import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET = 'email-auth-test-stable-secret-long-enough';
const { config } = await import('../server/config.js');
config.supabase.url = 'https://test.supabase.co';
config.supabase.secretKey = 'sb_secret_test';
config.mailerConfigured = true;
config.resendApiKey = 're_test';
config.mailFrom = 'mail@example.test';
config.exposeOtp = false;
config.otp.resendMs = 0;
const { beginSignup, resendSignup, beginPasswordReset, finishEmailChallenge } = await import('../server/email-auth.js');
const { loginWithPassword, startSession, currentUser } = await import('../server/auth.js');

test('verified signup and password recovery, expiry, attempts, replay, and revoked sessions', async () => {
  const originalFetch = globalThis.fetch;
  const users = [];
  const challenges = [];
  let lastCode;
  let mailCount = 0;
  const matches = (row, url) => [...url.searchParams].every(([key, value]) => !value.startsWith('eq.') || String(row[key]) === value.slice(3));
  globalThis.fetch = async (raw, options = {}) => {
    const url = new URL(raw);
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.hostname === 'api.resend.com') {
      mailCount++;
      lastCode = body.text.match(/Tu código es: (\d{6})/)[1];
      return Response.json({ id: 'mail-id' });
    }
    assert.equal(url.hostname, 'test.supabase.co');
    const store = url.pathname.endsWith('/users') ? users : challenges;
    const method = options.method || 'GET';
    if (method === 'GET') return Response.json(store.filter(row => matches(row, url)));
    if (method === 'POST') {
      const saved = structuredClone(body);
      if (store === users) Object.assign(saved, { last_name: body.last_name, password_hash: body.password_hash });
      store.push(saved);
      return Response.json([saved]);
    }
    const rows = store.filter(row => matches(row, url));
    rows.forEach(row => Object.assign(row, body));
    return Response.json(rows);
  };
  try {
    const input = { email: 'buyer@example.test', password: 'old-password-123', name: 'Ana', lastName: 'Perez', birthYear: 2000 };
    const signup = await beginSignup(input);
    const firstCode = lastCode;
    assert.equal(users.length, 0, 'No user before email confirmation');
    assert.equal(signup.devCode, undefined);
    assert.equal(JSON.stringify(challenges).includes(input.password), false, 'No plaintext password stored');
    const next = await resendSignup({ email: input.email, challengeId: signup.challengeId });
    await assert.rejects(finishEmailChallenge({ ...signup, code: firstCode, purpose: 'signup' }));
    const code = lastCode;
    await assert.rejects(finishEmailChallenge({ ...next, code, purpose: 'reset', password: 'new-password-123' }));
    await assert.rejects(finishEmailChallenge({ ...next, code: code === '000000' ? '111111' : '000000', purpose: 'signup' }));
    const user = await finishEmailChallenge({ ...next, code, purpose: 'signup' });
    assert.equal(users.length, 1);
    assert.equal(user.email, input.email);
    await assert.rejects(finishEmailChallenge({ ...next, code, purpose: 'signup' }));
    await loginWithPassword(input);
    let session;
    startSession({ cookie: (_name, value) => { session = value; } }, user);
    assert.ok(await currentUser({ headers: { cookie: `cs_session=${session}` } }));
    const reset = await beginPasswordReset({ email: input.email });
    const resetCode = lastCode;
    await assert.rejects(finishEmailChallenge({ ...reset, code: resetCode, purpose: 'reset', password: 'x' }));
    await finishEmailChallenge({ ...reset, code: resetCode, purpose: 'reset', password: 'new-password-123' });
    await assert.rejects(loginWithPassword(input));
    await loginWithPassword({ email: input.email, password: 'new-password-123' });
    assert.equal(await currentUser({ headers: { cookie: `cs_session=${session}` } }), null);
    await assert.rejects(finishEmailChallenge({ ...reset, code: resetCode, purpose: 'reset', password: 'another-password' }));
    const expired = await beginPasswordReset({ email: input.email });
    challenges.find(row => row.id === expired.challengeId).expires_at = 0;
    await assert.rejects(finishEmailChallenge({ ...expired, code: lastCode, purpose: 'reset', password: 'valid-password' }));
    const locked = await beginPasswordReset({ email: input.email });
    const validCode = lastCode;
    for (let i = 0; i < config.otp.maxAttempts; i++) await assert.rejects(finishEmailChallenge({ ...locked, code: validCode === '000000' ? '111111' : '000000', purpose: 'reset', password: 'valid-password' }));
    await assert.rejects(finishEmailChallenge({ ...locked, code: validCode, purpose: 'reset', password: 'valid-password' }));
    const before = mailCount;
    await beginPasswordReset({ email: 'unknown@example.test' });
    users.push({ id: 'google-user', email: 'google@example.test', provider: 'google' });
    await beginPasswordReset({ email: 'google@example.test' });
    assert.equal(mailCount, before, 'Unknown and Google-only accounts do not receive resets');
  } finally { globalThis.fetch = originalFetch; }
});
