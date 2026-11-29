import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildAuthApp, prisma, signUp } from './authHelpers.js';

const { app } = buildAuthApp();
const patchMe = (token: string, body: unknown) =>
  request(app).patch('/api/v1/users/me').set('Authorization', `Bearer ${token}`).send(body as object);

describe('profile', () => {
  it('returns the signed-in user without any secrets', async () => {
    const { accessToken, email } = await signUp(app);
    const res = await request(app).get('/api/v1/users/me').set('Authorization', `Bearer ${accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(email);
    expect(Object.keys(res.body.user).sort()).toEqual(
      ['createdAt', 'email', 'firstName', 'id', 'lastName', 'phone', 'preferences', 'role'].sort(),
    );
  });

  it('updates name, phone and print preferences', async () => {
    const { accessToken } = await signUp(app);
    const res = await patchMe(accessToken, {
      firstName: 'Dabo',
      lastName: 'Johnson',
      phone: '08099998888',
      preferences: { defaultDoubleSided: true },
    });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      firstName: 'Dabo',
      lastName: 'Johnson',
      phone: '+2348099998888',
      preferences: { defaultDoubleSided: true, bwEconomyMode: true },
    });
  });

  it.each([
    ['their role', { role: 'ADMIN' }],
    ['their email (needs verification)', { email: 'someone-else@uni.edu.ng' }],
    ['their password (has its own route)', { passwordHash: 'x' }],
    ['someone else', { id: '00000000-0000-7000-8000-000000000000', firstName: 'Hacker' }],
  ])('does not let a user change %s', async (_label, body) => {
    const { accessToken, user } = await signUp(app);
    const res = await patchMe(accessToken, body);
    expect(res.status).toBe(400);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.role).toBe('STUDENT');
    expect(row.firstName).toBe('Chinedu');
  });

  it('rejects an empty update and bad values', async () => {
    const { accessToken } = await signUp(app);
    expect((await patchMe(accessToken, {})).status).toBe(400);
    expect((await patchMe(accessToken, { phone: 'call me' })).status).toBe(400);
    expect((await patchMe(accessToken, { preferences: { bwEconomyMode: 'yes' } })).status).toBe(400);
  });
});
