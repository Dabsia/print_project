import type { User } from '../../generated/prisma/client.js';

/**
 * The only shape a user is ever sent to the client in. Building it field by
 * field means new columns (and the password hash) never leak by accident.
 */
export function toUserView(user: User) {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    phone: user.phone,
    role: user.role,
    preferences: {
      defaultDoubleSided: user.defaultDoubleSided,
      bwEconomyMode: user.bwEconomyMode,
    },
    createdAt: user.createdAt.toISOString(),
  };
}

export type UserView = ReturnType<typeof toUserView>;
