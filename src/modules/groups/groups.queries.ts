import { prisma } from "../../lib/prisma.js";
import type { GroupMemberRole, GroupStatus } from "../../generated/prisma/enums.js";

/** Consultas Prisma del módulo Grupos (tablas `grupos`, `miembros_grupo`, `categorias_grupo`). */

const groupSelect = {
  id: true,
  name: true,
  code: true,
  status: true,
  teacherId: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true } },
  teacher: { select: { id: true, name: true } },
  _count: { select: { members: true } },
} as const;

export type GroupRow = NonNullable<Awaited<ReturnType<typeof findGroupById>>>;
export type MemberRow = NonNullable<Awaited<ReturnType<typeof findMember>>>;

export function findGroupById(id: string) {
  return prisma.group.findUnique({ where: { id }, select: groupSelect });
}

export function findGroupByCode(code: string) {
  return prisma.group.findUnique({ where: { code }, select: groupSelect });
}

export function listGroups(filter: { teacherId?: string; status?: GroupStatus }) {
  return prisma.group.findMany({
    where: { teacherId: filter.teacherId, status: filter.status },
    select: groupSelect,
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
}

export function listGroupsOfMember(userId: string) {
  return prisma.group.findMany({
    where: { status: "active", members: { some: { userId } } },
    select: groupSelect,
    orderBy: { name: "asc" },
  });
}

export function codeExists(code: string) {
  return prisma.group.count({ where: { code } }).then((n) => n > 0);
}

export function categoryExists(id: number) {
  return prisma.groupCategory.count({ where: { id } }).then((n) => n > 0);
}

export function listCategories() {
  return prisma.groupCategory.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } });
}

export function insertGroup(data: { name: string; code: string; categoryId: number | null; teacherId: string }) {
  return prisma.group.create({ data, select: groupSelect });
}

export function updateGroup(id: string, data: { name?: string; code?: string; categoryId?: number | null; status?: GroupStatus }) {
  return prisma.group.update({ where: { id }, data, select: groupSelect });
}

const memberSelect = {
  role: true,
  joinedAt: true,
  user: { select: { id: true, name: true, username: true, email: true } },
} as const;

export function listMembers(groupId: string) {
  return prisma.groupMember.findMany({
    where: { groupId },
    select: memberSelect,
    orderBy: [{ role: "desc" }, { user: { name: "asc" } }],
  });
}

export function findMember(groupId: string, userId: string) {
  return prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId } }, select: memberSelect });
}

export function countMembers(groupId: string) {
  return prisma.groupMember.count({ where: { groupId } });
}

export function insertMember(groupId: string, userId: string) {
  return prisma.groupMember.create({ data: { groupId, userId }, select: memberSelect });
}

export function updateMemberRole(groupId: string, userId: string, role: GroupMemberRole) {
  return prisma.groupMember.update({ where: { groupId_userId: { groupId, userId } }, data: { role }, select: memberSelect });
}

export function deleteMember(groupId: string, userId: string) {
  return prisma.groupMember.delete({ where: { groupId_userId: { groupId, userId } } });
}

export function findUserForMembership(where: { id: string } | { email: string } | { username: string }) {
  return prisma.user.findUnique({ where, select: { id: true, role: true, status: true } });
}
