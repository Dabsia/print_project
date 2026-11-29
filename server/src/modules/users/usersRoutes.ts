import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import type { PrismaClient } from '../../lib/prisma.js';
import type { AccessTokens } from '../../lib/tokens.js';
import { authOf, requireAuth } from '../../middleware/requireAuth.js';
import { validate } from '../../middleware/validate.js';
import { nameField, phoneField } from '../auth/schemas.js';
import { toUserView } from './userView.js';

// Email and role are deliberately not editable here. Changing email needs
// a verification step (later phase); role is set by admins only.
const updateMeBody = z
  .strictObject({
    firstName: nameField.optional(),
    lastName: nameField.or(z.literal('')).optional(),
    phone: phoneField.optional(),
    preferences: z
      .strictObject({
        defaultDoubleSided: z.boolean().optional(),
        bwEconomyMode: z.boolean().optional(),
      })
      .optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'send at least one field to change');

export function usersRouter(deps: { prisma: PrismaClient; tokens: AccessTokens }): Router {
  const { prisma } = deps;
  const router = Router();
  router.use(requireAuth(deps.tokens, prisma));

  router.get('/me', async (_req, res) => {
    const user = await prisma.user.findUnique({ where: { id: authOf(res).userId } });
    if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in to continue');
    res.json({ user: toUserView(user) });
  });

  router.patch('/me', validate({ body: updateMeBody }), async (_req, res) => {
    const { preferences, ...profile } = res.locals.validated?.body as z.infer<typeof updateMeBody>;
    const user = await prisma.user.update({
      where: { id: authOf(res).userId },
      data: { ...profile, ...preferences },
    });
    res.json({ user: toUserView(user) });
  });

  return router;
}
