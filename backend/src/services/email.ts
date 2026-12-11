import nodemailer from 'nodemailer';

function createTransporter() {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const password = process.env.SMTP_PASS?.trim();
  if (!host || !user || !password) {
    throw new Error('Email delivery is not configured. Set SMTP_HOST, SMTP_USER, and SMTP_PASS.');
  }

  const port = Number(process.env.SMTP_PORT || 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP_PORT must be a valid TCP port.');
  }

  return nodemailer.createTransport({
    host,
    port,
    secure: process.env.SMTP_SECURE?.trim().toLowerCase() === 'true' || port === 465,
    auth: { user, pass: password },
  });
}

interface TransactionalEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

async function deliverEmail(message: TransactionalEmail): Promise<void> {
  const from = process.env.EMAIL_FROM?.trim();
  if (!from) throw new Error('Email delivery is not configured. Set EMAIL_FROM.');
  const apiKey = process.env.BREVO_API_KEY?.trim();
  if (apiKey) {
    const senderMatch = /^(.*?)\s*<([^<>]+)>$/.exec(from);
    const sender = senderMatch
      ? { name: senderMatch[1]!.trim(), email: senderMatch[2]!.trim() }
      : { email: from };
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender,
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text,
        htmlContent: message.html,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Transactional email provider returned HTTP ${response.status}.`);
    return;
  }

  await createTransporter().sendMail({ from, ...message });
}

export async function sendCustomerEmailCode(email: string, code: string): Promise<void> {
  await deliverEmail({
    to: email,
    subject: 'Your RJ Print HUB verification code',
    text: `Your RJ Print HUB verification code is ${code}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`,
    html: `<!doctype html><html><body style="margin:0;background:#f5f9fa;font-family:Arial,sans-serif;color:#17242b"><div style="max-width:520px;margin:32px auto;padding:32px;background:#fff;border:1px solid #dce8ec;border-radius:16px"><p style="margin:0 0 8px;color:#1683a2;font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase">RJ Print HUB</p><h1 style="margin:0 0 14px;font-size:24px">Verify your email</h1><p style="margin:0 0 20px;color:#53666e;line-height:1.6">Enter this one-time code to continue. It expires in 10 minutes.</p><div style="padding:18px;background:#eff8fa;border-radius:12px;text-align:center;font-size:32px;font-weight:700;letter-spacing:10px">${code}</div><p style="margin:20px 0 0;color:#70828a;font-size:13px;line-height:1.6">If you did not request this code, you can ignore this email. Never share your code with anyone.</p></div></body></html>`,
  });
}

export async function sendCustomerPasswordResetCode(email: string, code: string): Promise<void> {
  await deliverEmail({
    to: email,
    subject: 'Reset your RJ Print HUB password',
    text: `Your RJ Print HUB password reset code is ${code}. It expires in 10 minutes. If you did not request a password reset, you can ignore this email.`,
    html: `<!doctype html><html><body style="margin:0;background:#f5f9fa;font-family:Arial,sans-serif;color:#17242b"><div style="max-width:520px;margin:32px auto;padding:32px;background:#fff;border:1px solid #dce8ec;border-radius:16px"><p style="margin:0 0 8px;color:#1683a2;font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase">RJ Print HUB</p><h1 style="margin:0 0 14px;font-size:24px">Reset your password</h1><p style="margin:0 0 20px;color:#53666e;line-height:1.6">Use this one-time code to choose a new password. It expires in 10 minutes.</p><div style="padding:18px;background:#eff8fa;border-radius:12px;text-align:center;font-size:32px;font-weight:700;letter-spacing:10px">${code}</div><p style="margin:20px 0 0;color:#70828a;font-size:13px;line-height:1.6">If you did not request a password reset, ignore this email. Never share this code with anyone.</p></div></body></html>`,
  });
}

export async function sendCustomerEmailVerificationLink(email: string, verificationLink: string): Promise<void> {
  const safeVerificationLink = verificationLink
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

  await deliverEmail({
    to: email,
    subject: 'Verify your RJ Print HUB email',
    text: `Please verify your RJ Print HUB email by opening this link: ${verificationLink}\n\nIf you did not create this account, you can ignore this email.`,
    html: `<!doctype html><html><body style="margin:0;background:#f5f9fa;font-family:Arial,sans-serif;color:#17242b"><div style="max-width:520px;margin:32px auto;padding:32px;background:#fff;border:1px solid #dce8ec;border-radius:16px"><p style="margin:0 0 8px;color:#1683a2;font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase">RJ Print HUB</p><h1 style="margin:0 0 14px;font-size:24px">Verify your email</h1><p style="margin:0 0 20px;color:#53666e;line-height:1.6">Confirm this email address to finish setting up your account.</p><p style="margin:0 0 24px"><a href="${safeVerificationLink}" style="display:inline-block;padding:13px 22px;background:#0d0c22;color:#fff;text-decoration:none;border-radius:999px;font-weight:700">Verify email</a></p><p style="margin:0;color:#70828a;font-size:13px;line-height:1.6">If you did not create this account, you can ignore this email.</p></div></body></html>`,
  });
}
