import type { Prisma } from "@prisma/client";
import { prisma } from "../database/prisma";
import { NotFoundError } from "../@types/errors/not-found-error";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GUILD_LOOKUP_SELECT = {
  id: true,
  slug: true,
  name: true,
  description: true,
  iconUrl: true,
  ownerId: true,
  createdAt: true,
  updatedAt: true,
} as const;

type GuildLookupClient = Pick<Prisma.TransactionClient, "guild">;

function lookupOrder(identifier: string): Array<{ id: string } | { slug: string }> {
  return UUID_PATTERN.test(identifier)
    ? [{ id: identifier }, { slug: identifier }]
    : [{ slug: identifier }, { id: identifier }];
}

export async function findGuildByIdOrSlug(
  identifier: string,
  client: GuildLookupClient = prisma
) {
  const [primary, fallback] = lookupOrder(identifier);
  const primaryMatch = await client.guild.findUnique({
    where: primary,
    select: GUILD_LOOKUP_SELECT,
  });
  if (primaryMatch) return primaryMatch;
  return client.guild.findUnique({
    where: fallback,
    select: GUILD_LOOKUP_SELECT,
  });
}

export async function resolveGuildByIdOrSlug(
  identifier: string,
  client: GuildLookupClient = prisma
) {
  const guild = await findGuildByIdOrSlug(identifier, client);
  if (!guild) {
    throw new NotFoundError("Servidor não encontrado");
  }
  return guild;
}
