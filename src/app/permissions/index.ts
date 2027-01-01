import type { Prisma } from "@prisma/client";
import { prisma } from "../database/prisma";
import { ForbiddenError } from "../@types/errors/forbidden-error";
import { NotFoundError } from "../@types/errors/not-found-error";

/** Papéis de servidor (guild). Ordem do mais forte para o mais fraco. */
export const GUILD_ROLES = ["OWNER", "ADMIN", "MODERATOR", "MEMBER"] as const;
export type GuildRole = (typeof GUILD_ROLES)[number];

/** Papéis atribuíveis por endpoint — OWNER só via transferência de propriedade. */
export const ASSIGNABLE_ROLES = ["ADMIN", "MODERATOR", "MEMBER"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export const ROLE_RANK: Record<GuildRole, number> = {
  OWNER: 4,
  ADMIN: 3,
  MODERATOR: 2,
  MEMBER: 1,
};

/** Catálogo de permissões. `recurso:ação`. */
export const PERMISSIONS = {
  GUILD_UPDATE: "guild:update",
  GUILD_DELETE: "guild:delete",
  GUILD_TRANSFER_OWNERSHIP: "guild:transfer_ownership",
  CHANNEL_CREATE: "channel:create",
  CHANNEL_UPDATE: "channel:update",
  CHANNEL_DELETE: "channel:delete",
  MEMBER_ADD: "member:add",
  MEMBER_REMOVE: "member:remove",
  MEMBER_ROLE: "member:role",
  INVITE_CREATE: "invite:create",
  MESSAGE_DELETE_ANY: "message:delete_any",
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

const ADMIN_PERMISSIONS: Permission[] = [
  PERMISSIONS.GUILD_UPDATE,
  PERMISSIONS.CHANNEL_CREATE,
  PERMISSIONS.CHANNEL_UPDATE,
  PERMISSIONS.CHANNEL_DELETE,
  PERMISSIONS.MEMBER_ADD,
  PERMISSIONS.MEMBER_REMOVE,
  PERMISSIONS.MEMBER_ROLE,
  PERMISSIONS.INVITE_CREATE,
  PERMISSIONS.MESSAGE_DELETE_ANY,
];

/** Matriz papel → permissões. ADMIN gerencia o servidor, mas não transfere nem apaga. */
export const ROLE_PERMISSIONS: Record<GuildRole, readonly Permission[]> = {
  OWNER: Object.values(PERMISSIONS),
  ADMIN: ADMIN_PERMISSIONS,
  MODERATOR: [PERMISSIONS.CHANNEL_UPDATE, PERMISSIONS.INVITE_CREATE],
  MEMBER: [],
};

export function normalizeRole(role?: string | null): GuildRole {
  const upper = (role ?? "").toUpperCase();
  return (GUILD_ROLES as readonly string[]).includes(upper)
    ? (upper as GuildRole)
    : "MEMBER";
}

export function isAssignableRole(role: string): role is AssignableRole {
  return (ASSIGNABLE_ROLES as readonly string[]).includes(role.toUpperCase());
}

export function permissionsForRole(role: GuildRole): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}

export function hasPermission(role: GuildRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function roleRank(role: GuildRole): number {
  return ROLE_RANK[role];
}

/**
 * Regras de hierarquia para alterar/criar papel:
 * - ninguém atribui OWNER (só transferência de propriedade);
 * - OWNER não tem o papel alterado por este fluxo;
 * - não se concede papel acima do próprio;
 * - não-owner só altera membro de rank estritamente menor.
 */
export function canManageRole(
  actor: GuildRole,
  targetRole: GuildRole,
  newRole: GuildRole
): boolean {
  if (newRole === "OWNER" || targetRole === "OWNER") return false;
  if (actor === "OWNER") return true;
  if (ROLE_RANK[newRole] > ROLE_RANK[actor]) return false;
  if (ROLE_RANK[targetRole] >= ROLE_RANK[actor]) return false;
  return true;
}

type RoleDbClient = Pick<Prisma.TransactionClient, "guildMember" | "channelMember">;

interface GuildOwnerRef {
  id: string;
  ownerId: string;
}

/**
 * Resolve o papel do usuário na guild.
 * Precedência: Guild.ownerId > GuildMember.role > fallback legado (ChannelMember).
 */
export async function resolveGuildRole(
  guild: GuildOwnerRef,
  userId: string,
  client: RoleDbClient = prisma
): Promise<GuildRole | null> {
  if (guild.ownerId === userId) return "OWNER";

  const membership = await client.guildMember.findUnique({
    where: { guildId_userId: { guildId: guild.id, userId } },
    select: { role: true },
  });
  if (membership) return normalizeRole(membership.role);

  // Fallback para dados anteriores ao GuildMember (migração preguiçosa).
  const legacy = await client.channelMember.findFirst({
    where: { userId, channel: { guildId: guild.id } },
    select: { role: true },
  });
  if (legacy) {
    const role = normalizeRole(legacy.role);
    return role === "OWNER" ? "ADMIN" : role;
  }
  return null;
}

export interface GuildAccess {
  guild: GuildOwnerRef;
  role: GuildRole;
}

export async function assertGuildMembership(
  guildId: string,
  userId: string
): Promise<GuildAccess> {
  const guild = await prisma.guild.findUnique({
    where: { id: guildId },
    select: { id: true, ownerId: true },
  });
  if (!guild) {
    throw new NotFoundError("Servidor não encontrado");
  }
  const role = await resolveGuildRole(guild, userId);
  if (!role) {
    throw new ForbiddenError("Sem acesso a este servidor");
  }
  return { guild, role };
}

export async function assertGuildPermission(
  guildId: string,
  userId: string,
  permission: Permission
): Promise<GuildAccess> {
  const access = await assertGuildMembership(guildId, userId);
  if (!hasPermission(access.role, permission)) {
    throw new ForbiddenError("Sem permissão para esta ação");
  }
  return access;
}
