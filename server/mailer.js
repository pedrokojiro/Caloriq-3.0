// Envio de e-mails transacionais pelo Resend (https://resend.com).
// Sem RESEND_API_KEY nada é enviado; com MAIL_DEV_LOG=true o conteúdo é
// registrado no console para testes locais. Nunca ative isso em produção.

const RESEND_URL = 'https://api.resend.com/emails';

function createMailer({ apiKey = process.env.RESEND_API_KEY, from = process.env.RESEND_FROM, devLog = process.env.MAIL_DEV_LOG === 'true', fetchImpl = fetch } = {}) {
  const key = apiKey?.trim();
  const sender = from?.trim();
  const logLocally = !key && devLog && process.env.NODE_ENV !== 'production' && process.env.RENDER !== 'true';
  const configured = Boolean(key && sender && !/@seu-dominio\.com\s*>?$/i.test(sender));

  async function sendEmail({ to, subject, text, html }) {
    if (logLocally) {
      console.info(`[mail:dev] para ${to} | ${subject}\n${text}`);
      return { delivered: false };
    }
    if (!configured) return { delivered: false };

    const response = await fetchImpl(RESEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: sender, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw Object.assign(new Error('O Resend recusou o envio.'), { providerStatus: response.status });
    return { delivered: true };
  }

  sendEmail.available = configured || logLocally;
  return sendEmail;
}

module.exports = { createMailer };
