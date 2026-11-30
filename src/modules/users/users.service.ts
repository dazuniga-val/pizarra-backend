import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";
import { HttpError } from "../../lib/http-errors.js";
import { prisma } from "../../lib/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { CreateUserInput, ListUsersQuery, UpdateUserInput, UserDto, UserListDto } from "./users.types.js";

/** Reglas del módulo Usuarios (solo admin). */

const scrypt = promisify(scryptCallback) as (password: string, salt: string, keylen: number) => Promise<Buffer>;

/** Mismo formato que `auth.password.ts` y `prisma/seed.ts`: `scrypt$<sal hex>$<hash hex 64 bytes>`. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  return `scrypt$${salt}$${(await scrypt(password, salt, 64)).toString("hex")}`;
}

const SELECT = {
  id: true,
  name: true,
  username: true,
  email: true,
  role: true,
  area: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;
type Row = Prisma.UserGetPayload<{ select: typeof SELECT }>;

const toDto = (u: Row): UserDto => ({ ...u, createdAt: u.createdAt.toISOString(), updatedAt: u.updatedAt.toISOString() });
const notFound = () => new HttpError(404, "not_found", "Usuario no encontrado.");

export async function listUsers(q: ListUsersQuery): Promise<UserListDto> {
  const where: Prisma.UserWhereInput = {
    role: q.role,
    status: q.status,
    ...(q.search
      ? { OR: [{ name: { contains: q.search } }, { username: { contains: q.search } }, { email: { contains: q.search } }] }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.user.findMany({ where, select: SELECT, orderBy: { name: "asc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.user.count({ where }),
  ]);
  return { items: rows.map(toDto), total, page: q.page, pageSize: q.pageSize };
}

export async function getUser(id: string): Promise<UserDto> {
  const u = await prisma.user.findUnique({ where: { id }, select: SELECT });
  if (!u) throw notFound();
  return toDto(u);
}

export async function createUser(input: CreateUserInput): Promise<UserDto> {
  const taken = await prisma.user.findFirst({
    where: { OR: [{ username: input.username }, { email: input.email }] },
    select: { username: true },
  });
  if (taken) {
    const field = taken.username === input.username ? "username" : "email";
    throw new HttpError(409, "duplicate", "Ya existe un usuario con ese usuario o correo.", { [field]: ["Ya está en uso."] });
  }
  const { password, ...data } = input;
  const u = await prisma.user.create({
    data: { ...data, area: data.area ?? null, passwordHash: await hashPassword(password) },
    select: SELECT,
  });
  return toDto(u);
}

export async function updateUser(actorId: string, id: string, input: UpdateUserInput): Promise<UserDto> {
  await getUser(id);
  // Evita que un admin se quite el acceso a sí mismo.
  if (id === actorId && ((input.role && input.role !== "admin") || (input.status && input.status !== "active"))) {
    throw new HttpError(409, "self_lockout", "No puedes cambiar tu propio rol o estado.");
  }
  const u = await prisma.user.update({ where: { id }, data: input, select: SELECT });
  return toDto(u);
}

export async function resetPassword(id: string, password: string): Promise<void> {
  await getUser(id);
  await prisma.user.update({ where: { id }, data: { passwordHash: await hashPassword(password) } });
}
