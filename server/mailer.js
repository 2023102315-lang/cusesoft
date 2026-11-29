import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, outboxDir } from './config.js';

export async function sendMail({ to, subject, html, text, meta = {} }) {
  if (config.mailerConfigured) {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: config.mailFrom,
        to: Array.isArray(to) ? to : [to],
        subject, html, text,
        ...(config.mailReplyTo ? { reply_to: config.mailReplyTo } : {}),
      }),
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.id) {
      // Do not log provider response bodies: they may contain personal data.
      throw new Error(`Resend no aceptó el correo (HTTP ${response.status}). Revisa dominio, remitente y API key.`);
    }
    // Accepted by the provider; inbox delivery is not confirmed by this response.
    return { delivered: true, messageId: result.id };
  }
  if (!config.devMode) {
    throw new Error('Configura RESEND_API_KEY y MAIL_FROM para enviar correos.');
  }

  const id = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const htmlFile = `${id}.html`;
  fs.writeFileSync(path.join(outboxDir, htmlFile), html, 'utf8');
  fs.writeFileSync(
    path.join(outboxDir, `${id}.json`),
    JSON.stringify(
      {
        id,
        to,
        subject,
        createdAt: new Date().toISOString(),
        htmlFile,
        ...meta,
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(`[mail:dev] "${subject}" → ${to}. Vista previa: ${config.appUrl}/api/dev/outbox/${id}`);
  return { delivered: false, previewUrl: `/api/dev/outbox/${id}` };
}

export function listOutbox() {
  const entries = [];
  for (const file of fs.readdirSync(outboxDir)) {
    if (!file.endsWith('.json')) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(outboxDir, file), 'utf8'));
      entries.push(data);
    } catch {
      /* archivo corrupto: se ignora */
    }
  }
  return entries.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function readOutbox(id) {
  if (!/^[a-zA-Z0-9-]+$/.test(id)) return null;
  const file = path.join(outboxDir, `${id}.html`);
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, 'utf8');
}
