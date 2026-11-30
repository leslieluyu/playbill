/**
 * Send magic-link email. Falls back to console log when no mail provider is set.
 *
 * Env (first match wins):
 *   RESEND_API_KEY + PLAYBILL_MAIL_FROM
 *   PLAYBILL_SMTP_URL (smtp://user:pass@host:587) — not fully implemented; logs instead
 */
const FROM = process.env.PLAYBILL_MAIL_FROM || "Playbill <noreply@localhost>";

export async function sendMagicLinkEmail({ to, link }) {
  const key = process.env.RESEND_API_KEY;
  const subject = "登录 Playbill";
  const text = `点此登录（15 分钟内有效）：\n\n${link}\n\n如果不是你本人操作，请忽略此邮件。`;
  const html = `<p>点此登录 Playbill（15 分钟内有效）：</p><p><a href="${link}">${link}</a></p><p style="color:#666">如果不是你本人操作，请忽略此邮件。</p>`;

  if (key) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from: FROM, to: [to], subject, text, html }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Resend ${res.status}: ${body}`);
    }
    return { via: "resend" };
  }

  console.log(`[playbill-auth] magic link for ${to}:\n${link}`);
  return { via: "log" };
}
