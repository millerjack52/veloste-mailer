const assert = require('node:assert/strict');
const { test, mock } = require('node:test');
const nodemailer = require('nodemailer');
const handler = require('../api/contact');

test('contact validation, delivery, retry limit, and provider failure', async () => {
  let deliveries = 0;
  const transport = mock.method(nodemailer, 'createTransport', () => ({
    async sendMail(mail) {
      deliveries++;
      assert.equal(mail.replyTo.address, 'visitor@example.test');
      assert.equal(mail.html, undefined);
      if (mail.subject.endsWith('Unavailable')) throw new Error('private provider details');
    },
  }));
  const origin = 'https://www.veloste.com';
  const input = { name: 'A', email: 'visitor@example.test', message: 'A website quote, please.' };
  const request = async (body, overrides = {}) => {
    const result = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(value) { this.body = value; } };
    await handler({
      method: 'POST', headers: {origin, 'content-type': 'application/json'},
      socket: {remoteAddress: '127.0.0.1'}, body, ...overrides,
    }, result);
    return result;
  };
  try {
    assert.equal((await request(null, {method: 'OPTIONS'})).statusCode, 204);
    assert.equal((await request(input, {headers:{origin:'https://example.test'}})).statusCode, 403);
    assert.equal((await request('{')).statusCode, 400);
    assert.equal((await request({...input, name:''})).statusCode, 400);
    assert.equal((await request({...input, message:'x'.repeat(33000)})).statusCode, 413);
    const failed = await request({...input, name:'Unavailable'});
    assert.equal(failed.statusCode, 502);
    assert.ok(!failed.body.includes('private'));
    for (let i = 0; i < 4; i++) {
      const result = await request(input);
      assert.equal(result.statusCode, 200);
      assert.equal(result.headers['Cache-Control'], 'no-store');
      assert.deepEqual(JSON.parse(result.body), {ok:true});
    }
    const blocked = await request(input);
    assert.equal(blocked.statusCode, 429);
    assert.ok(Number(blocked.headers['Retry-After']) > 0);
    assert.equal(deliveries, 5);
  } finally { transport.mock.restore(); }
});
