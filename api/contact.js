const nodemailer = require('nodemailer');
const { isIP } = require('node:net');
const { RateLimiterMemory } = require('rate-limiter-flexible');
const { z } = require('zod');

const origins = new Set(['https://www.veloste.com', 'https://veloste.com', 'https://veloste.github.io']);
if (process.env.NODE_ENV !== 'production') origins.add('http://localhost:5173');
const schema = z.object({
  name: z.string().trim().min(1).max(100).regex(/^[^\r\n]+$/),
  email: z.string().trim().max(254).email(),
  message: z.string().trim().min(5).max(5000),
});
const maxBytes = 32 * 1024;
// Each running instance has a ceiling even when many source addresses are used.
const perClient = new RateLimiterMemory({ points: 5, duration: 600 });
const perInstance = new RateLimiterMemory({ points: 60, duration: 600 });

function respond(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (req.body !== undefined) {
    const body = req.body;
    const encoded = Buffer.isBuffer(body) ? body : typeof body === 'string' ? body : JSON.stringify(body);
    if (Buffer.byteLength(encoded) > maxBytes) throw new RangeError();
    return typeof body === 'string' || Buffer.isBuffer(body) ? JSON.parse(encoded.toString()) : body;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) throw new RangeError();
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Origin');
  const origin = req.headers.origin;
  if (origin && !origins.has(origin)) return respond(res, 403, { error: 'Origin not allowed.' });
  if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return respond(res, 405, { error: 'Method not allowed.' });
  }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return respond(res, 415, { error: 'Expected a JSON message.' });
  }
  if (Number(req.headers['content-length']) > maxBytes) return respond(res, 413, { error: 'Message is too large.' });

  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    return respond(res, err instanceof RangeError ? 413 : 400, { error: 'Invalid message.' });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return respond(res, 400, { error: 'Check your name, email, and message.' });

  // Only the Vercel deployment can use its platform-overwritten forwarding header.
  const ip = process.env.VERCEL === '1' ? req.headers['x-vercel-forwarded-for'] : req.socket?.remoteAddress;
  const address = typeof ip === 'string' ? ip.split(',')[0].trim() : '';
  try {
    await perClient.consume(isIP(address) ? address : 'unknown');
    await perInstance.consume('mail');
  } catch (limit) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil(limit.msBeforeNext / 1000))));
    return respond(res, 429, { error: 'Please wait before sending another message.' });
  }

  const { name, email, message } = parsed.data;
  try {
    const port = Number(process.env.SMTP_PORT || 465);
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      requireTLS: port !== 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
    await transport.sendMail({
      from: process.env.MAIL_FROM, to: process.env.MAIL_TO,
      replyTo: { name, address: email },
      subject: `Veloste contact from ${name}`,
      text: `Name: ${name}\nEmail: ${email}\n\n${message}`,
    });
    return respond(res, 200, { ok: true });
  } catch {
    return respond(res, 502, { error: 'Unable to send. Please email contact@veloste.com.' });
  }
};
