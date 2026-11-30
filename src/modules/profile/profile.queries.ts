import { prisma } from "../../lib/prisma.js";
import type { UpdateProfileInput } from "./profile.types.js";

const PROFILE_SELECT = {
  id: true,
  name: true,
  username: true,
  email: true,
  role: true,
  area: true,
  avatarPath: true,
  createdAt: true,
  updatedAt: true,
  preferences: {
    select: { theme: true, language: true, notifications: true, cameraDeviceId: true, micDeviceId: true },
  },
} as const;

export function findProfile(userId: string) {
  return prisma.user.findUnique({ where: { id: userId }, select: PROFILE_SELECT });
}

export type ProfileRow = NonNullable<Awaited<ReturnType<typeof findProfile>>>;

export async function updateProfile(userId: string, input: UpdateProfileInput) {
  return prisma.$transaction(async (tx) => {
    if (input.name !== undefined || input.area !== undefined) {
      await tx.user.update({
        where: { id: userId },
        data: { name: input.name, area: input.area === undefined ? undefined : input.area || null },
      });
    }
    if (input.preferences && Object.keys(input.preferences).length > 0) {
      await tx.userPreference.upsert({
        where: { userId },
        create: { userId, ...input.preferences },
        update: input.preferences,
      });
    }
    return tx.user.findUniqueOrThrow({ where: { id: userId }, select: PROFILE_SELECT });
  });
}

export function setAvatarPath(userId: string, avatarPath: string | null) {
  return prisma.user.update({ where: { id: userId }, data: { avatarPath }, select: PROFILE_SELECT });
}
