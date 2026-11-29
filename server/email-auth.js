import crypto from 'node:crypto';
import { config } from './config.js';
import { deliveryRequest } from './delivery.js';
import { preparePasswordRegistration, hashPassword } from './auth.js';
import { createRemoteUser, findRemoteUser, patchRemoteUser } from './supabase.js';
import { cacheUser } from './models/db.js';
import { sendMail } from './mailer.js';
import { otpEmail } from './emails.js';
import { HttpError, normalizeEmail, isValidEmail, hashOtp, sixDigitCode } from './util.js';

const table = '/rest/v1/email_challenges';
const representation = { Prefer: 'return=representation' };
const invalid = () => new HttpError(400, 'El código no es válido o venció. Solicita uno nuevo.', 'OTP_WRONG');

function emailValue(value) {
  const email = normalizeEmail(value);
  if (!isValidEmail(email)) throw new HttpError(400, 'Ingresa un correo electrónico válido.', 'INVALID_EMAIL');
  return email;
}

async function issue(email, purpose, profile) {
  const now = Date.now();
  const [old] = await deliveryRequest(table, { query: { email: `eq.${email}`, purpose: `eq.${purpose}`, limit: '1' } });
  if (old && now < Number(old.resend_at)) {
    throw new HttpError(429, 'Espera antes de pedir otro código.', { code: 'RESEND_COOLDOWN', retryAfter: Math.ceil((Number(old.resend_at) - now) / 1000) });
  }
  const sameWindow = old && now - Number(old.window_start) < 3600000;
  if (sameWindow && old.sent_count >= config.otp.maxPerHour) throw new HttpError(429, 'Demasiados códigos solicitados. Intenta en una hora.', 'OTP_LIMIT');
  const code = sixDigitCode();
  const row = {
    id: crypto.randomUUID(), email, purpose, profile,
    code_hash: hashOtp(email, code), attempts: 0, consumed: false,
    expires_at: now + config.otp.ttlMs, resend_at: now + config.otp.resendMs,
    window_start: sameWindow ? old.window_start : now, sent_count: sameWindow ? old.sent_count + 1 : 1,
  };
  // Compare-and-swap prevents concurrent requests from replacing a newer code.
  const rows = await deliveryRequest(table, {
    method: old ? 'PATCH' : 'POST', query: old ? { id: `eq.${old.id}` } : {},
    body: row, headers: representation,
  });
  if (!rows?.length) throw new HttpError(409, 'Ya se solicitó otro código. Intenta de nuevo.', 'OTP_REPLACED');
  try {
    await sendMail({ to: email, ...otpEmail({ code, purpose: profile?.setup ? 'password' : purpose }), meta: { kind: purpose } });
  } catch {
    await deliveryRequest(table, { method: 'PATCH', query: { id: `eq.${row.id}` }, body: { consumed: true, profile: null }, headers: representation });
    throw new HttpError(502, 'No pudimos enviar el código por correo. Intenta de nuevo.', 'EMAIL_FAILED');
  }
  return { challengeId: row.id, email, expiresAt: row.expires_at, resendAt: row.resend_at, ...(config.exposeOtp ? { devCode: code } : {}) };
}

export async function beginSignup(input) {
  const profile = await preparePasswordRegistration(input);
  return issue(profile.email, 'signup', profile);
}

export async function resendSignup({ email, challengeId }) {
  email = emailValue(email);
  if (!/^[a-f0-9-]{36}$/i.test(String(challengeId))) throw invalid();
  const [row] = await deliveryRequest(table, { query: { id: `eq.${challengeId}`, email: `eq.${email}`, purpose: 'eq.signup', consumed: 'eq.false', limit: '1' } });
  if (!row?.profile || await findRemoteUser('email', email)) throw invalid();
  return issue(email, 'signup', row.profile);
}

export async function beginPasswordReset({ email }) {
  email = emailValue(email);
  const user = await findRemoteUser('email', email);
  // Google-only and unknown accounts receive the same response.
  if (!user?.passwordHash) return { email, challengeId: crypto.randomUUID(), resendAt: Date.now() + config.otp.resendMs };
  return issue(email, 'reset', { userId: user.id, passwordFingerprint: crypto.createHash('sha256').update(user.passwordHash).digest('hex') });
}

export async function beginPasswordSetup(actor) {
  const user = actor && await findRemoteUser('id', actor.id);
  if (!user) throw new HttpError(401, 'Inicia sesión para agregar una contraseña.');
  if (user.passwordHash) throw new HttpError(409, 'Tu cuenta ya tiene contraseña. Usa la recuperación si la olvidaste.');
  return issue(user.email, 'reset', { userId: user.id, setup: true });
}

export async function finishEmailChallenge({ email, challengeId, code, purpose, password, actor, setupOnly = false }) {
  email = emailValue(email);
  if (!/^[a-f0-9-]{36}$/i.test(String(challengeId)) || !/^\d{6}$/.test(String(code))) throw invalid();
  if (purpose === 'reset' && (typeof password !== 'string' || password.length < 6 || password.length > 128)) throw new HttpError(400, 'La contraseña debe tener entre 6 y 128 caracteres.', 'INVALID_PASSWORD');
  const [row] = await deliveryRequest(table, { query: { id: `eq.${challengeId}`, email: `eq.${email}`, purpose: `eq.${purpose}`, limit: '1' } });
  if (!row || row.consumed || Number(row.expires_at) <= Date.now() || row.attempts >= config.otp.maxAttempts) throw invalid();
  if (setupOnly && !row.profile?.setup) throw invalid();
  if (row.profile?.setup && actor?.id !== row.profile.userId) throw invalid();
  const correct = row.code_hash === hashOtp(email, String(code));
  const claimed = await deliveryRequest(table, {
    method: 'PATCH', query: { id: `eq.${row.id}`, attempts: `eq.${row.attempts}`, consumed: 'eq.false' },
    body: { attempts: row.attempts + 1, ...(correct ? { consumed: true, profile: null } : {}) }, headers: representation,
  });
  if (!claimed?.length || !correct) throw invalid();
  if (purpose === 'signup') {
    if (!row.profile || await findRemoteUser('email', email)) throw invalid();
    return cacheUser(await createRemoteUser(row.profile));
  }
  const user = await findRemoteUser('email', email);
  if (row.profile?.setup) {
    if (!user || user.id !== actor.id || user.passwordHash) throw invalid();
    return cacheUser(await patchRemoteUser(user.id, { password_hash: hashPassword(password) }));
  }
  if (!user?.passwordHash || user.id !== row.profile?.userId || crypto.createHash('sha256').update(user.passwordHash).digest('hex') !== row.profile.passwordFingerprint) throw invalid();
  await patchRemoteUser(user.id, { password_hash: hashPassword(password) });
  return null;
}
