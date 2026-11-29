import type { Store } from 'express-rate-limit';
import { SignJWT } from 'jose';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { hashToken } from '../src/lib/tokens.js';
import {
  buildAuthApp,
  cookieValue,
  prisma,
  refreshCookieOf,
  signUp,
  signupBody,
  STRONG_PASSWORD,
  uniqueEmail,
  waitForResetToken,
} from './authHelpers.js';
import { FRONTEND } from './helpers.js';

const { app, logs, sent, config } = buildAuthApp();
const api = () => request(app);
const me = (token: string) => api().get('/api/v1/users/me').set('Authorization', `Bearer ${token}`);

describe('sign up', () => {
  it('creates the account, signs the user in and sets a locked-down refresh cookie', async () => {
    const { res, email } = await signUp(app, { email: '  New.Student@Uni.EDU.ng ' });
    expect(res.body.user).toMatchObject({
      email: 'new.student@uni.edu.ng',
      firstName: 'Chinedu',
      lastName: 'Okafor',
      phone: '+2348123456789',
      role: 'STUDENT',
      preferences: { defaultDoubleSided: false, bwEconomyMode: true },
    });
    expect(res.body.expiresIn).toBe(900);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2|Printing2Day/);

    const cookie = refreshCookieOf(res)!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
    expect(cookie).not.toContain(res.body.accessToken);
    expect(email).toBeDefined();
  });

  it('stores an Argon2id hash, never the password', async () => {
    const { user } = await signUp(app);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);
    expect(row.passwordHash).not.toContain(STRONG_PASSWORD);
    expect(row.termsAcceptedAt).toBeInstanceOf(Date);
  });

  it('stores only a hash of the refresh token', async () => {
    const { res, user } = await signUp(app);
    const token = cookieValue(refreshCookieOf(res)!);
    const rows = await prisma.refreshToken.findMany({ where: { session: { userId: user.id } } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toBe(hashToken(token));
    expect(rows[0]!.tokenHash).not.toBe(token);
  });

  it('accepts Nigerian phone numbers written the local way', async () => {
    const { user } = await signUp(app, { phone: '0812-345-6789' });
    expect(user.phone).toBe('+2348123456789');
  });

  it('refuses a second account for the same email, whatever the letter case', async () => {
    const { email } = await signUp(app);
    const res = await api().post('/api/v1/auth/signup').send(signupBody({ email: email.toUpperCase() }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it.each([
    ['too short', 'Ab1'],
    ['no uppercase letter', 'printing2day'],
    ['no number', 'PrintingToday'],
    ['too long', `A1${'x'.repeat(127)}`],
  ])('rejects a password with %s', async (_label, password) => {
    const res = await api().post('/api/v1/auth/signup').send(signupBody({ password }));
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual([expect.objectContaining({ path: 'password' })]);
  });

  it('requires the terms to be accepted', async () => {
    const res = await api().post('/api/v1/auth/signup').send(signupBody({ acceptTerms: false }));
    expect(res.status).toBe(400);
  });

  it.each([
    ['make themselves an admin', { role: 'ADMIN' }],
    ['set their own wallet balance', { balance: 1_000_000 }],
  ])('does not let a user %s', async (_label, extra) => {
    const res = await api().post('/api/v1/auth/signup').send({ ...signupBody(), ...extra });
    expect(res.status).toBe(400);
  });

  it.each(['<script>alert(1)</script>', 'Robert"); DROP TABLE'])('rejects a name like %s', async (fullName) => {
    const res = await api().post('/api/v1/auth/signup').send(signupBody({ fullName }));
    expect(res.status).toBe(400);
  });

  it('accepts names with accents, hyphens and apostrophes', async () => {
    const { user } = await signUp(app, { fullName: "Adaèze O'Neil-Nwosu" });
    expect(user).toMatchObject({ firstName: 'Adaèze', lastName: "O'Neil-Nwosu" });
  });
});

describe('log in', () => {
  it('signs in with the right password, ignoring email letter case', async () => {
    const { email } = await signUp(app);
    const res = await api().post('/api/v1/auth/login').send({ email: email.toUpperCase(), password: STRONG_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(email);
    expect(refreshCookieOf(res)).toBeDefined();
    expect((await me(res.body.accessToken)).status).toBe(200);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const { email } = await signUp(app);
    const wrong = await api().post('/api/v1/auth/login').send({ email, password: 'WrongPass1' });
    const unknown = await api().post('/api/v1/auth/login').send({ email: uniqueEmail(), password: 'WrongPass1' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(unknown.body.error.message).toBe(wrong.body.error.message);
    expect(refreshCookieOf(wrong)).toBeUndefined();
  });

  it('locks an account for a while after 10 wrong passwords, without affecting others', async () => {
    const { app: fresh } = buildAuthApp();
    const victim = await signUp(fresh);
    const other = await signUp(fresh);
    for (let i = 0; i < 10; i++) {
      const res = await request(fresh).post('/api/v1/auth/login').send({ email: victim.email, password: `Guess${i}xx` });
      expect(res.status).toBe(401);
    }
    const blocked = await request(fresh).post('/api/v1/auth/login').send({ email: victim.email, password: STRONG_PASSWORD });
    expect(blocked.status).toBe(429);
    const unaffected = await request(fresh).post('/api/v1/auth/login').send({ email: other.email, password: STRONG_PASSWORD });
    expect(unaffected.status).toBe(200);
  });

  it('refuses logins (503) rather than allowing unlimited guesses when Redis is down', async () => {
    const broken = (): Store => ({
      increment: async () => {
        throw new Error('redis down');
      },
      decrement: async () => {},
      resetKey: async () => {},
    });
    const { app: noRedis } = buildAuthApp({ rateLimitStore: broken });
    const res = await request(noRedis).post('/api/v1/auth/login').send({ email: uniqueEmail(), password: 'x' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('TEMPORARILY_UNAVAILABLE');
  });

  it('blocks a login form posted from another website', async () => {
    const res = await api().post('/api/v1/auth/login').set('Origin', 'https://evil.example').send({});
    expect(res.status).toBe(403);
  });

  it('never writes the password to the logs', async () => {
    await api().post('/api/v1/auth/login').send({ email: uniqueEmail(), password: 'Log-Leak-Check-9' });
    expect(logs.text()).not.toContain('Log-Leak-Check-9');
  });
});

describe('access tokens', () => {
  it('are required for /users/me', async () => {
    const res = await api().get('/api/v1/users/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('are rejected if tampered with', async () => {
    const { accessToken } = await signUp(app);
    const [header, payload, signature] = accessToken.split('.');
    const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString());
    const forged = Buffer.from(JSON.stringify({ ...claims, role: 'ADMIN' })).toString('base64url');
    expect((await me(`${header}.${forged}.${signature}`)).status).toBe(401);
  });

  it('are rejected when unsigned (alg "none")', async () => {
    const { accessToken } = await signUp(app);
    const payload = accessToken.split('.')[1];
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    expect((await me(`${header}.${payload}.`)).status).toBe(401);
  });

  it('are rejected when signed with a different secret', async () => {
    const { user, accessToken } = await signUp(app);
    const sid = JSON.parse(Buffer.from(accessToken.split('.')[1]!, 'base64url').toString()).sid;
    const forged = await new SignJWT({ sid, role: 'STUDENT' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuer('yoursmartprint-api')
      .setAudience('yoursmartprint-web')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('an-attacker-guessed-secret-0123456789abcdef'));
    expect((await me(forged)).status).toBe(401);
  });

  it('are rejected once expired', async () => {
    const { user, accessToken } = await signUp(app);
    const sid = JSON.parse(Buffer.from(accessToken.split('.')[1]!, 'base64url').toString()).sid;
    const expired = await new SignJWT({ sid, role: 'STUDENT' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuer('yoursmartprint-api')
      .setAudience('yoursmartprint-web')
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(config.JWT_SECRET));
    expect((await me(expired)).status).toBe(401);
  });

  it('stop working as soon as the user logs out, not when they expire', async () => {
    const { agent, accessToken } = await signUp(app);
    expect((await me(accessToken)).status).toBe(200);
    expect((await agent.post('/api/v1/auth/logout').set('Origin', FRONTEND)).status).toBe(204);
    expect((await me(accessToken)).status).toBe(401);
  });
});

describe('refreshing the session', () => {
  it('swaps the refresh cookie for a new one each time', async () => {
    const { agent, res: signupRes } = await signUp(app);
    const first = cookieValue(refreshCookieOf(signupRes)!);
    const res = await agent.post('/api/v1/auth/refresh').set('Origin', FRONTEND);
    expect(res.status).toBe(200);
    expect(res.body.user).toBeDefined();
    expect((await me(res.body.accessToken)).status).toBe(200);
    const second = cookieValue(refreshCookieOf(res)!);
    expect(second).not.toBe(first);
  });

  it('asks a second tab to retry when two refreshes race, without signing anyone out', async () => {
    const { res: signupRes } = await signUp(app);
    const cookie = `ysp_refresh=${cookieValue(refreshCookieOf(signupRes)!)}`;
    const winner = await api().post('/api/v1/auth/refresh').set('Cookie', cookie);
    expect(winner.status).toBe(200);
    const raced = await api().post('/api/v1/auth/refresh').set('Cookie', cookie);
    expect(raced.status).toBe(409);
    expect(raced.body.error.code).toBe('REFRESH_CONFLICT');
    // The browser now holds the winner's cookie, and it still works.
    const retry = await api()
      .post('/api/v1/auth/refresh')
      .set('Cookie', `ysp_refresh=${cookieValue(refreshCookieOf(winner)!)}`);
    expect(retry.status).toBe(200);
  });

  it('signs the thief and the owner out when an old refresh token is replayed later', async () => {
    const { res: signupRes } = await signUp(app);
    const stolen = cookieValue(refreshCookieOf(signupRes)!);
    const ownerRefresh = await api().post('/api/v1/auth/refresh').set('Cookie', `ysp_refresh=${stolen}`);
    expect(ownerRefresh.status).toBe(200);
    const ownerCookie = cookieValue(refreshCookieOf(ownerRefresh)!);

    // Pretend the stolen token was swapped a minute ago, past the race allowance.
    await prisma.refreshToken.update({
      where: { tokenHash: hashToken(stolen) },
      data: { usedAt: new Date(Date.now() - 60_000) },
    });
    const replay = await api().post('/api/v1/auth/refresh').set('Cookie', `ysp_refresh=${stolen}`);
    expect(replay.status).toBe(401);
    expect(refreshCookieOf(replay)).toMatch(/ysp_refresh=;/);

    const owner = await api().post('/api/v1/auth/refresh').set('Cookie', `ysp_refresh=${ownerCookie}`);
    expect(owner.status).toBe(401);
    expect((await me(ownerRefresh.body.accessToken)).status).toBe(401);
    expect(logs.text()).toContain('refresh token reused');
  });

  it.each([
    ['no cookie', undefined],
    ['a made-up cookie', `ysp_refresh=${'A'.repeat(43)}`],
    ['a malformed cookie', 'ysp_refresh=../../etc/passwd'],
  ])('refuses with %s', async (_label, cookie) => {
    const req = api().post('/api/v1/auth/refresh');
    const res = await (cookie ? req.set('Cookie', cookie) : req);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_REFRESH_TOKEN');
  });

  it('refuses after the session has passed its absolute expiry', async () => {
    const { res: signupRes, user } = await signUp(app);
    await prisma.session.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await api()
      .post('/api/v1/auth/refresh')
      .set('Cookie', `ysp_refresh=${cookieValue(refreshCookieOf(signupRes)!)}`);
    expect(res.status).toBe(401);
  });
});

describe('logging out', () => {
  it('ends the session and clears the cookie', async () => {
    const { agent } = await signUp(app);
    const res = await agent.post('/api/v1/auth/logout').set('Origin', FRONTEND);
    expect(res.status).toBe(204);
    expect(refreshCookieOf(res)).toMatch(/ysp_refresh=;.*Expires=Thu, 01 Jan 1970/);
    expect((await agent.post('/api/v1/auth/refresh')).status).toBe(401);
  });

  it('can sign out every device at once', async () => {
    const phone = await signUp(app);
    const laptop = await api().post('/api/v1/auth/login').send({ email: phone.email, password: STRONG_PASSWORD });
    const res = await api().post('/api/v1/auth/logout-all').set('Authorization', `Bearer ${phone.accessToken}`);
    expect(res.status).toBe(204);
    expect((await me(phone.accessToken)).status).toBe(401);
    expect((await me(laptop.body.accessToken)).status).toBe(401);
  });

  it('cannot be triggered from another website', async () => {
    const { agent, accessToken } = await signUp(app);
    const res = await agent.post('/api/v1/auth/logout').set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect((await me(accessToken)).status).toBe(200);
  });
});

describe('forgot and reset password', () => {
  it('answers the same way whether or not the account exists', async () => {
    const { email } = await signUp(app);
    const known = await api().post('/api/v1/auth/forgot-password').send({ email });
    const unknown = await api().post('/api/v1/auth/forgot-password').send({ email: uniqueEmail() });
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(unknown.body).toEqual(known.body);
  });

  it('emails a link that keeps the token out of server logs, and stores only its hash', async () => {
    const { email, user } = await signUp(app);
    await api().post('/api/v1/auth/forgot-password').send({ email });
    const token = await waitForResetToken(sent, email);
    const mail = sent.find((m) => m.to === email)!;
    expect(mail.text).toContain(`${FRONTEND}/reset-password#token=${token}`);
    const row = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.tokenHash).toBe(hashToken(token));
    expect(logs.text()).not.toContain(token);
  });

  it('resets the password, signs out every device, and works only once', async () => {
    const { email, accessToken } = await signUp(app);
    await api().post('/api/v1/auth/forgot-password').send({ email });
    const token = await waitForResetToken(sent, email);

    const reset = await api().post('/api/v1/auth/reset-password').send({ token, password: 'BrandNew2Pass' });
    expect(reset.status).toBe(204);
    expect((await me(accessToken)).status).toBe(401);

    const oldLogin = await api().post('/api/v1/auth/login').send({ email, password: STRONG_PASSWORD });
    expect(oldLogin.status).toBe(401);
    const newLogin = await api().post('/api/v1/auth/login').send({ email, password: 'BrandNew2Pass' });
    expect(newLogin.status).toBe(200);

    const again = await api().post('/api/v1/auth/reset-password').send({ token, password: 'Another3Pass' });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVALID_RESET_TOKEN');
  });

  it('rejects an expired link', async () => {
    const { email, user } = await signUp(app);
    await api().post('/api/v1/auth/forgot-password').send({ email });
    const token = await waitForResetToken(sent, email);
    await prisma.passwordResetToken.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(Date.now() - 1) } });
    const res = await api().post('/api/v1/auth/reset-password').send({ token, password: 'BrandNew2Pass' });
    expect(res.status).toBe(400);
  });

  it('makes older links stop working when a new one is requested', async () => {
    const { app: fresh, sent: freshSent } = buildAuthApp();
    const { email } = await signUp(fresh);
    await request(fresh).post('/api/v1/auth/forgot-password').send({ email });
    const first = await waitForResetToken(freshSent, email);
    freshSent.length = 0;
    await request(fresh).post('/api/v1/auth/forgot-password').send({ email });
    const second = await waitForResetToken(freshSent, email);
    expect(second).not.toBe(first);
    expect((await request(fresh).post('/api/v1/auth/reset-password').send({ token: first, password: 'BrandNew2Pass' })).status).toBe(400);
    expect((await request(fresh).post('/api/v1/auth/reset-password').send({ token: second, password: 'BrandNew2Pass' })).status).toBe(204);
  });

  it('limits reset emails to 3 an hour per address', async () => {
    const { app: fresh } = buildAuthApp();
    const email = uniqueEmail();
    for (let i = 0; i < 3; i++) {
      expect((await request(fresh).post('/api/v1/auth/forgot-password').send({ email })).status).toBe(202);
    }
    expect((await request(fresh).post('/api/v1/auth/forgot-password').send({ email })).status).toBe(429);
  });

  it('applies the password rules to the new password', async () => {
    const res = await api().post('/api/v1/auth/reset-password').send({ token: 'A'.repeat(43), password: 'weak' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });
});

describe('changing password', () => {
  it('needs the current password', async () => {
    const { accessToken } = await signUp(app);
    const res = await api()
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: 'NotMine123', newPassword: 'BrandNew2Pass' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('WRONG_PASSWORD');
  });

  it('keeps this device signed in but signs out the others', async () => {
    const here = await signUp(app);
    const elsewhere = await api().post('/api/v1/auth/login').send({ email: here.email, password: STRONG_PASSWORD });
    const res = await api()
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${here.accessToken}`)
      .send({ currentPassword: STRONG_PASSWORD, newPassword: 'BrandNew2Pass' });
    expect(res.status).toBe(204);
    expect((await me(here.accessToken)).status).toBe(200);
    expect((await me(elsewhere.body.accessToken)).status).toBe(401);
    const login = await api().post('/api/v1/auth/login').send({ email: here.email, password: 'BrandNew2Pass' });
    expect(login.status).toBe(200);
  });

  it('requires being signed in', async () => {
    const res = await api()
      .post('/api/v1/auth/change-password')
      .send({ currentPassword: STRONG_PASSWORD, newPassword: 'BrandNew2Pass' });
    expect(res.status).toBe(401);
  });
});
