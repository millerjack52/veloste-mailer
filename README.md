# Veloste contact API

The Vercel function accepts JSON from the Veloste website and delivers enquiries to the configured SMTP mailbox. Use Node 24 and run `npm ci` and `npm test` before deploying. Tests use a mock transport.

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, and `MAIL_TO` in the project environment. Message bodies and provider errors stay out of application logs.

Each running function instance permits five valid attempts per client IP and 60 total attempts per ten minutes. To apply a limit across function instances, configure a [Vercel WAF rate limit](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting) on `POST /api/contact`, keyed by client IP. Keep OPTIONS available for browser preflight. Upstream limits and function limits both return HTTP 429.
