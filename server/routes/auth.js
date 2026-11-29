import { HttpError } from '../util.js';
import { Router } from 'express';
import {
  getMe,
  googleLogin,
  login,
  logout,
  register,
  requestOtpCode,
  updateProfile,
  verifyOtpCode,
} from '../controllers/authController.js';
import { requireAuth } from '../middlewares/auth.js';
import { otpRequestLimiter, otpVerifyLimiter } from '../middlewares/rateLimit.js';
import { resendSignup, beginPasswordReset, beginPasswordSetup, finishEmailChallenge } from '../email-auth.js';
import { startSession, endSession } from '../auth.js';
import { publicUser } from '../models/db.js';

const router = Router();

router.get('/api/auth/me', getMe);
router.post('/api/auth/register', otpRequestLimiter, register);
router.post('/api/auth/register/resend', otpRequestLimiter, async (req, res) => res.json(await resendSignup(req.body || {})));
router.post('/api/auth/register/verify', otpVerifyLimiter, async (req, res) => {
  const user = await finishEmailChallenge({ ...req.body, purpose: 'signup' });
  startSession(res, user);
  res.status(201).json({ user: publicUser(user) });
});
router.post('/api/auth/password/setup/request', requireAuth, otpRequestLimiter, async (req, res) => {
  res.json(await beginPasswordSetup(req.user));
});
router.post('/api/auth/password/setup/verify', requireAuth, otpVerifyLimiter, async (req, res) => {
  const user = await finishEmailChallenge({ ...req.body, email: req.user.email, purpose: 'reset', actor: req.user, setupOnly: true });
  if (!user) throw new HttpError(400, 'Solicita un código desde tu perfil.');
  startSession(res, user);
  res.json({ user: publicUser(user) });
});
router.post('/api/auth/password/request', otpRequestLimiter, async (req, res) => res.json({ ok: true, ...await beginPasswordReset(req.body || {}) }));
router.post('/api/auth/password/reset', otpVerifyLimiter, async (req, res) => {
  await finishEmailChallenge({ ...req.body, purpose: 'reset' });
  endSession(res);
  res.json({ ok: true });
});
router.post('/api/auth/login', otpVerifyLimiter, login);
router.post('/api/auth/otp/request', otpRequestLimiter, requestOtpCode);
router.post('/api/auth/otp/verify', otpVerifyLimiter, verifyOtpCode);
router.post('/api/auth/google', otpVerifyLimiter, googleLogin);
router.post('/api/auth/logout', logout);
router.patch('/api/auth/profile', requireAuth, updateProfile);

export default router;
