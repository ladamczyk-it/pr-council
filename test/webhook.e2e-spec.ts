import { createHmac } from 'node:crypto';

import request from 'supertest';

import { GitHubSignatureGuard } from '#src/webhook/github-signature.guard.js';

import { appEnv } from './helpers/fakeGitHub.js';
import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';

const sign = (body: string, secret = appEnv.GITHUB_WEBHOOK_SECRET): string =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

const ping = JSON.stringify({ zen: 'Design for failure.', installation: { id: 456 } });

describe('POST /webhooks/github', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await getApp();
  });

  afterAll(async () => {
    await app.close();
  });

  const deliver = (body: string, headers: Record<string, string>) =>
    request(app.getHttpServer())
      .post('/webhooks/github')
      .set({ 'content-type': 'application/json', ...headers })
      .send(body);

  it('accepts an event with a valid signature', async () => {
    const response = await deliver(ping, {
      'x-github-event': 'ping',
      'x-hub-signature-256': sign(ping),
    });

    expect(response.status).toBe(202);
  });

  const signed = (signature: string) => ({ 'x-hub-signature-256': signature });

  it.each([
    ['no signature', ping, {}],
    ['a signature made with another secret', ping, signed(sign(ping, 'another-secret'))],
    ['a signature that is too short', ping, signed(sign(ping).slice(0, -1))],
    ['a signature that is too long', ping, signed(`${sign(ping)}0`)],
    ['a signature without sha256=', ping, signed(sign(ping).slice('sha256='.length))],
    ['a body changed after signing', `${ping} `, signed(sign(ping))],
  ])('refuses %s with 401', async (_case, body, headers: Record<string, string>) => {
    const response = await deliver(body, { 'x-github-event': 'ping', ...headers });

    expect(response.status).toBe(401);
  });

  it('refuses a wrong signature on an event from another installation with 401', async () => {
    const body = JSON.stringify({ installation: { id: 999 } });

    const response = await deliver(body, {
      'x-github-event': 'ping',
      'x-hub-signature-256': sign(body, 'another-secret'),
    });

    expect(response.status).toBe(401);
  });

  const bootMessage = 'Missing GITHUB_WEBHOOK_SECRET: it proves that an event comes from GitHub';

  it('stops the boot when GITHUB_WEBHOOK_SECRET is unset', () => {
    delete process.env.GITHUB_WEBHOOK_SECRET;

    expect(() => new GitHubSignatureGuard()).toThrow(bootMessage);
  });

  it.each([
    ['empty', ''],
    ['blank', '  \n'],
  ])('stops the boot when GITHUB_WEBHOOK_SECRET is %s', (_case, secret) => {
    process.env.GITHUB_WEBHOOK_SECRET = secret;

    expect(() => new GitHubSignatureGuard()).toThrow(bootMessage);
  });

  const deliverSigned = (payload: object, headers: Record<string, string>) => {
    const body = JSON.stringify(payload);

    return deliver(body, { 'x-hub-signature-256': sign(body), ...headers });
  };

  it.each([
    ['another installation', { installation: { id: 999 } }],
    ['no installation', {}],
    ['a null installation', { installation: null }],
    ['the installation id as a string', { installation: { id: '456' } }],
  ])('ignores an event with %s', async (_case, payload) => {
    const response = await deliverSigned(payload, { 'x-github-event': 'pull_request' });

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({
      ignored: "the event is not from the council's installation",
    });
  });

  it.each([
    ['a ping event', { 'x-github-event': 'ping' }],
    ['an event without the event header', {}],
  ])('ignores %s from its installation', async (_case, headers: Record<string, string>) => {
    const response = await deliverSigned({ installation: { id: 456 } }, headers);

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ ignored: 'only pull_request events start a case' });
  });

  const pingOfSize = (bytes: number) => ({
    installation: { id: 456 },
    filler: 'x'.repeat(bytes),
  });

  it('accepts a signed 300 KB event', async () => {
    const response = await deliverSigned(pingOfSize(300 * 1024), { 'x-github-event': 'ping' });

    expect(response.status).toBe(202);
  });

  it('refuses a body over 1 MB with 413, before the signature check', async () => {
    const body = JSON.stringify(pingOfSize(1024 * 1024));

    const response = await deliver(body, { 'x-github-event': 'ping' });

    expect(response.status).toBe(413);
  });
});
