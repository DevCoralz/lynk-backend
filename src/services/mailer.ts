import nodemailer, { type Transporter } from 'nodemailer';
import { config } from '../config.js';

const transport: Transporter | null = config.mail.host
  ? nodemailer.createTransport({
      host: config.mail.host,
      port: config.mail.port,
      secure: config.mail.secure,
      auth:
        config.mail.user && config.mail.pass
          ? { user: config.mail.user, pass: config.mail.pass }
          : undefined,
    })
  : null;

async function deliver(to: string, subject: string, text: string): Promise<void> {
  if (!transport) {
    // No SMTP configured (local dev / CI): the message is printed instead of
    // sent. Never logged in production, so codes stay out of prod logs.
    if (config.isProduction) {
      throw new Error('SMTP is not configured; cannot deliver email');
    }
    console.log(`[mailer] to=${to} subject="${subject}"\n${text}\n[/mailer]`);
    return;
  }

  await transport.sendMail({ from: config.mail.from, to, subject, text });
}

export function sendVerificationCode(to: string, code: string): Promise<void> {
  return deliver(
    to,
    'Your Lynk verification code',
    `Your Lynk verification code is ${code}. It expires in 15 minutes.`,
  );
}

export function sendPasswordReset(to: string, token: string): Promise<void> {
  const link = `${config.publicAppUrl}/reset-password?token=${encodeURIComponent(token)}`;
  return deliver(
    to,
    'Reset your Lynk password',
    `Reset your Lynk password with this link (valid for 30 minutes):\n${link}\n\nIf you did not request this, ignore this email.`,
  );
}
