import { Prisma } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { prisma } from "../database/prisma";
import { logger } from "../../shared/logger";
import { ApiError } from "../@types/api/api-error";
import { ForbiddenError } from "../@types/errors/forbidden-error";
import { NotFoundError } from "../@types/errors/not-found-error";
import { ValidationError } from "../@types/errors/validation-error";
import { ConflictError } from "../@types/errors/conflict-error";
import { presence } from "./presence.service";
import {
  PERMISSIONS,
  assertGuildMembership,
  assertGuildPermission,
  canManageRole,
  hasPermission,
  normalizeRole,
  permissionsForRole,
  resolveGuildRole,
  roleRank,
  type GuildRole,
} from "../permissions";
import { emitGuildEvent, emitUserEvent, removeUserFromGuildRoom } from "./events";
import { resolveGuildByIdOrSlug } from "./guild-lookup";
import {
  generateUniqueGuildSlug,
  isValidGuildSlug,
} from "../utils/guild-slug";
import type {
  AddMemberInput,
  AudioAttachmentInput,
  CreateChannelInput,
  CreateGuildInput,
  MediaAttachmentInput,
  PresenceStatus,
  TransferOwnershipInput,
  UpdateChannelInput,
  UpdateGuildInput,
  UpdateMemberRoleInput,
} from "./realtime.schema";

export interface AuthContext {
  userId: string;
}

const MESSAGE_AUTHOR_SELECT = {
  displayName: true,
  username: true,
  avatarUrl: true,
  nameColor: true,
} as const;

type MessageAuthorRow = {
  displayName: string;
  username: string;
  avatarUrl?: string | null;
  nameColor?: string | null;
} | null;

type ReplyRow = {
  id: string;
  authorId: string;
  content: string;
  kind?: string | null;
  audioUrl?: string | null;
  deletedAt?: Date | null;
  author?: MessageAuthorRow;
} | null;

type MessageAttachmentRow = {
  id: string;
  type: string;
  url: string;
  mimeType: string;
  size: number;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
};

type MessageReactionRow = {
  emoji: string;
  userId: string;
};

export interface MessageReactionDTO {
  emoji: string;
  count: number;
  userIds: string[];
}

export function toMessageDTO(message: {
  id: string;
  channelId: string;
  authorId: string;
  clientMessageId: string;
  content: string;
  kind?: string | null;
  audioUrl?: string | null;
  audioDurationMs?: number | null;
  attachments?: MessageAttachmentRow[];
  reactions?: MessageReactionRow[];
  createdAt: Date;
  updatedAt: Date;
  editedAt?: Date | null;
  deletedAt?: Date | null;
  deletedById?: string | null;
  replyTo?: ReplyRow;
  author?: MessageAuthorRow;
}) {
  const deleted = Boolean(message.deletedAt);
  const audioUrl = deleted ? null : (message.audioUrl ?? null);
  const attachments = deleted
    ? []
    : (message.attachments ?? []).map((item) => ({
        id: item.id,
        type: item.type,
        url: item.url,
        mimeType: item.mimeType,
        size: item.size,
        width: item.width ?? null,
        height: item.height ?? null,
        durationMs: item.durationMs ?? null,
      }));
  const reactionMap = new Map<string, MessageReactionDTO>();
  if (!deleted) {
    for (const reaction of message.reactions ?? []) {
      const current = reactionMap.get(reaction.emoji);
      if (current) {
        current.count += 1;
        current.userIds.push(reaction.userId);
      } else {
        reactionMap.set(reaction.emoji, {
          emoji: reaction.emoji,
          count: 1,
          userIds: [reaction.userId],
        });
      }
    }
  }
  const reactions = deleted ? [] : [...reactionMap.values()];
  const reply = message.deletedAt ? null : (message.replyTo ?? null);
  const replyDeleted = Boolean(reply?.deletedAt);
  const resolvedKind =
    message.kind ??
    (audioUrl
      ? "AUDIO"
      : attachments.some((a) => a.type === "VIDEO")
        ? "VIDEO"
        : attachments.some((a) => a.type === "IMAGE")
          ? "IMAGE"
          : "TEXT");
  return {
    id: message.id,
    channelId: message.channelId,
    authorId: message.authorId,
    clientMessageId: message.clientMessageId,
    content: deleted ? "" : message.content,
    kind: resolvedKind,
    audioUrl,
    audioDurationMs: deleted ? null : (message.audioDurationMs ?? null),
    attachments,
    reactions,
    createdAt: message.createdAt.toISOString(),
    updatedAt: message.updatedAt.toISOString(),
    editedAt: message.editedAt ? message.editedAt.toISOString() : null,
    deleted,
    deletedAt: message.deletedAt ? message.deletedAt.toISOString() : null,
    deletedById: message.deletedById ?? null,
    replyTo: reply
      ? {
          id: reply.id,
          authorId: reply.authorId,
          authorDisplayName: reply.author?.displayName ?? null,
          authorUsername: reply.author?.username ?? null,
          authorAvatarUrl: reply.author?.avatarUrl ?? null,
          authorColor: reply.author?.nameColor ?? null,
          content: replyDeleted ? "" : reply.content,
          kind: reply.kind ?? (reply.audioUrl ? "AUDIO" : "TEXT"),
          deleted: replyDeleted,
        }
      : null,
    authorDisplayName: message.author?.displayName ?? null,
    authorUsername: message.author?.username ?? null,
    authorAvatarUrl: message.author?.avatarUrl ?? null,
    authorColor: message.author?.nameColor ?? null,
  };
}

export type MessageDTO = ReturnType<typeof toMessageDTO>;

const MESSAGE_QUERY_INCLUDE = {
  author: { select: MESSAGE_AUTHOR_SELECT },
  attachments: { orderBy: { createdAt: "asc" as const } },
  reactions: {
    select: { emoji: true, userId: true },
    orderBy: { createdAt: "asc" as const },
  },
  replyTo: {
    include: { author: { select: MESSAGE_AUTHOR_SELECT } },
  },
} as const;

export async function assertChannelMembership(
  channelId: string,
  userId: string
) {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { id: true },
  });
  if (!channel) {
    throw new NotFoundError("Canal não encontrado");
  }
  const member = await prisma.channelMember.findUnique({
    where: { channelId_userId: { channelId, userId } },
  });
  if (!member) {
    throw new ForbiddenError("Sem acesso a este canal");
  }
  return member;
}

export async function sendChannelMessage(input: {
  channelId: string;
  authorId: string;
  content: string;
  clientMessageId: string;
  audio?: AudioAttachmentInput;
  attachments?: MediaAttachmentInput[];
  replyToId?: string | null;
}): Promise<{ message: MessageDTO; deduplicated: boolean }> {
  await assertChannelMembership(input.channelId, input.authorId);

  const replyToId = input.replyToId?.trim() || null;
  if (replyToId) {
    const replied = await prisma.message.findUnique({
      where: { id: replyToId },
      select: { id: true, channelId: true },
    });
    if (!replied || replied.channelId !== input.channelId) {
      throw new ValidationError("Mensagem respondida não encontrada neste canal");
    }
  }

  const mediaAttachments = input.attachments ?? [];
  const kind = input.audio
    ? "AUDIO"
    : mediaAttachments.some((item) => item.type === "VIDEO")
      ? "VIDEO"
      : mediaAttachments.some((item) => item.type === "IMAGE")
        ? "IMAGE"
        : "TEXT";

  try {
    const created = await prisma.message.create({
      data: {
        channelId: input.channelId,
        authorId: input.authorId,
        content:
          input.audio || mediaAttachments.length > 0
            ? input.content.trim()
            : input.content,
        clientMessageId: input.clientMessageId,
        kind,
        audioUrl: input.audio?.url ?? null,
        audioDurationMs: input.audio?.durationMs ?? null,
        ...(mediaAttachments.length > 0
          ? {
              attachments: {
                create: mediaAttachments.map((item) => ({
                  type: item.type,
                  url: item.url,
                  mimeType: item.mimeType,
                  size: item.size,
                  width: item.width ?? null,
                  height: item.height ?? null,
                  durationMs: item.durationMs ?? null,
                })),
              },
            }
          : {}),
        replyToId,
      },
      include: MESSAGE_QUERY_INCLUDE,
    });
    return { message: toMessageDTO(created), deduplicated: false };
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      const existing = await prisma.message.findUnique({
        where: { clientMessageId: input.clientMessageId },
        include: MESSAGE_QUERY_INCLUDE,
      });
      if (existing) {
        return { message: toMessageDTO(existing), deduplicated: true };
      }
    }
    throw err;
  }
}

export async function listChannelMessages(input: {
  channelId: string;
  userId: string;
  cursor?: string;
  limit?: number;
}): Promise<{ messages: MessageDTO[]; nextCursor: string | null }> {
  await assertChannelMembership(input.channelId, input.userId);

  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);

  let cursorCreatedAt: Date | undefined;
  if (input.cursor) {
    const cursorMsg = await prisma.message.findUnique({
      where: { id: input.cursor },
    });
    if (!cursorMsg || cursorMsg.channelId !== input.channelId) {
      throw new NotFoundError("Cursor inválido");
    }
    cursorCreatedAt = cursorMsg.createdAt;
  }

  const rows = await prisma.message.findMany({
    where: {
      channelId: input.channelId,
      deletedAt: null,
      clearedAt: null,
      ...(cursorCreatedAt ? { createdAt: { lt: cursorCreatedAt } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit + 1,
    include: MESSAGE_QUERY_INCLUDE,
  });

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  // Retorna em ordem cronológica (mais antiga primeiro) para renderização.
  const ordered = [...page].reverse();

  return {
    messages: ordered.map(toMessageDTO),
    nextCursor: hasMore && ordered.length > 0 ? ordered[0].id : null,
  };
}

const MESSAGE_SEARCH_INCLUDE = {
  ...MESSAGE_QUERY_INCLUDE,
  channel: { select: { name: true } },
} as const;

export interface MessageSearchResult extends MessageDTO {
  channelName: string;
}

function stripAt(value: string): string {
  return value.trim().replace(/^@+/, "");
}

function buildHasConditions(raw: string): Prisma.MessageWhereInput[] {
  const tokens = raw
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  const conditions: Prisma.MessageWhereInput[] = [];
  for (const token of tokens) {
    switch (token) {
      case "link":
      case "links":
        conditions.push({
          OR: [
            { content: { contains: "http://", mode: "insensitive" } },
            { content: { contains: "https://", mode: "insensitive" } },
            { content: { contains: "www.", mode: "insensitive" } },
          ],
        });
        break;
      case "image":
      case "imagem":
      case "foto":
        conditions.push({ attachments: { some: { type: "IMAGE" } } });
        break;
      case "video":
      case "vídeo":
        conditions.push({ attachments: { some: { type: "VIDEO" } } });
        break;
      case "audio":
      case "áudio":
      case "som":
        conditions.push({
          OR: [{ kind: "AUDIO" }, { audioUrl: { not: null } }],
        });
        break;
      case "file":
      case "arquivo":
      case "anexo":
      case "attachment":
        conditions.push({
          OR: [
            { attachments: { some: {} } },
            { kind: "AUDIO" },
            { audioUrl: { not: null } },
          ],
        });
        break;
      default:
        break;
    }
  }
  return conditions;
}

/**
 * Busca mensagens do servidor com filtros compostos (texto, autor, canal,
 * menções e tipo de conteúdo). Restrita aos canais em que o usuário é membro.
 */
export async function searchGuildMessages(input: {
  guildIdOrSlug: string;
  userId: string;
  q?: string;
  channelId?: string;
  from?: string;
  mentions?: string;
  has?: string;
  cursor?: string;
  limit?: number;
}): Promise<{ results: MessageSearchResult[]; nextCursor: string | null }> {
  const { guild } = await assertGuildMembership(input.guildIdOrSlug, input.userId);
  const accessible = await prisma.channel.findMany({
    where: {
      guildId: guild.id,
      members: { some: { userId: input.userId } },
    },
    select: { id: true, name: true },
  });

  let channels = accessible;
  if (input.channelId) {
    const selected = accessible.find((channel) => channel.id === input.channelId);
    if (!selected) {
      const exists = await prisma.channel.findFirst({
        where: { id: input.channelId, guildId: guild.id },
        select: { id: true },
      });
      if (!exists) throw new NotFoundError("Canal não encontrado");
      throw new ForbiddenError("Sem acesso a este canal");
    }
    channels = [selected];
  }
  if (channels.length === 0) {
    return { results: [], nextCursor: null };
  }

  const channelIds = channels.map((channel) => channel.id);
  const channelNameById = new Map(channels.map((channel) => [channel.id, channel.name]));
  const and: Prisma.MessageWhereInput[] = [
    { channelId: { in: channelIds }, deletedAt: null, clearedAt: null },
  ];

  const text = input.q?.trim();
  if (text) {
    and.push({ content: { contains: text, mode: "insensitive" } });
  }

  const fromTarget = input.from ? stripAt(input.from) : "";
  if (fromTarget) {
    and.push({
      OR: [
        { authorId: fromTarget },
        { author: { username: { equals: fromTarget, mode: "insensitive" } } },
        { author: { displayName: { equals: fromTarget, mode: "insensitive" } } },
      ],
    });
  }

  const mentionsTarget = input.mentions ? stripAt(input.mentions) : "";
  if (mentionsTarget) {
    const mentionedUser = await prisma.user.findFirst({
      where: {
        OR: [
          { id: mentionsTarget },
          { username: { equals: mentionsTarget, mode: "insensitive" } },
          { displayName: { equals: mentionsTarget, mode: "insensitive" } },
        ],
      },
      select: { username: true },
    });
    const username = mentionedUser?.username ?? mentionsTarget;
    and.push({ content: { contains: `@${username}`, mode: "insensitive" } });
  }

  if (input.has?.trim()) {
    and.push(...buildHasConditions(input.has));
  }

  if (input.cursor) {
    const cursorMessage = await prisma.message.findUnique({
      where: { id: input.cursor },
      select: { id: true, channelId: true, createdAt: true },
    });
    if (!cursorMessage || !channelIds.includes(cursorMessage.channelId)) {
      throw new ValidationError("Cursor inválido");
    }
    and.push({ createdAt: { lt: cursorMessage.createdAt } });
  }

  const limit = Math.min(Math.max(input.limit ?? 25, 1), 50);
  const rows = await prisma.message.findMany({
    where: { AND: and },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    include: MESSAGE_SEARCH_INCLUDE,
  });
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const results: MessageSearchResult[] = page.map((row) => ({
    ...toMessageDTO(row),
    channelName:
      (row as { channel?: { name?: string } | null }).channel?.name ??
      channelNameById.get(row.channelId) ??
      "",
  }));
  return {
    results,
    nextCursor:
      hasMore && page.length > 0 ? page[page.length - 1].id : null,
  };
}

export async function editChannelMessage(input: {
  channelId: string;
  messageId: string;
  userId: string;
  content: string;
  removeAttachmentIds?: string[];
}): Promise<MessageDTO> {
  await assertChannelMembership(input.channelId, input.userId);

  const message = await prisma.message.findUnique({
    where: { id: input.messageId },
    include: MESSAGE_QUERY_INCLUDE,
  });
  if (!message || message.channelId !== input.channelId) {
    throw new NotFoundError("Mensagem não encontrada");
  }
  if (message.deletedAt) {
    throw new ConflictError("Mensagem apagada não pode ser editada");
  }
  if (message.authorId !== input.userId) {
    throw new ForbiddenError("Você só pode editar suas próprias mensagens");
  }
  if ((message.kind ?? "TEXT") === "AUDIO" || message.audioUrl) {
    throw new ValidationError("Mensagens de áudio não podem ser editadas");
  }

  const removeSet = new Set(input.removeAttachmentIds ?? []);
  const currentAttachments = message.attachments ?? [];
  const idsToDelete = currentAttachments
    .filter((item) => removeSet.has(item.id))
    .map((item) => item.id);
  const remainingAttachments = currentAttachments.filter(
    (item) => !removeSet.has(item.id),
  );
  const nextContent = input.content.trim();

  if (nextContent.length === 0 && remainingAttachments.length === 0) {
    throw new ValidationError(
      "A mensagem precisa manter texto ou ao menos um anexo",
    );
  }

  const nextKind = remainingAttachments.some((item) => item.type === "VIDEO")
    ? "VIDEO"
    : remainingAttachments.some((item) => item.type === "IMAGE")
      ? "IMAGE"
      : "TEXT";

  if (idsToDelete.length > 0) {
    await prisma.messageAttachment.deleteMany({
      where: {
        messageId: input.messageId,
        id: { in: idsToDelete },
      },
    });
  }

  const updated = await prisma.message.update({
    where: { id: input.messageId },
    data: {
      content: nextContent,
      kind: nextKind,
      editedAt: new Date(),
    },
    include: MESSAGE_QUERY_INCLUDE,
  });
  return toMessageDTO(updated);
}

export async function deleteChannelMessage(input: {
  channelId: string;
  messageId: string;
  userId: string;
}): Promise<MessageDTO> {
  await assertChannelMembership(input.channelId, input.userId);

  const message = await prisma.message.findUnique({
    where: { id: input.messageId },
    include: {
      ...MESSAGE_QUERY_INCLUDE,
      channel: { select: { guildId: true } },
    },
  });
  if (!message || message.channelId !== input.channelId) {
    throw new NotFoundError("Mensagem não encontrada");
  }
  if (message.deletedAt) {
    return toMessageDTO(message);
  }

  if (message.authorId !== input.userId) {
    const { role } = await assertGuildPermission(
      message.channel.guildId,
      input.userId,
      PERMISSIONS.MESSAGE_DELETE_ANY
    );
    if (!hasPermission(role, PERMISSIONS.MESSAGE_DELETE_ANY)) {
      throw new ForbiddenError("Sem permissão para apagar esta mensagem");
    }
  }

  const updated = await prisma.message.update({
    where: { id: input.messageId },
    data: {
      deletedAt: new Date(),
      deletedById: input.userId,
    },
    include: MESSAGE_QUERY_INCLUDE,
  });
  return toMessageDTO(updated);
}

export const CHANNEL_CLEAR_LIMIT = 100;

export interface ClearChannelResult {
  channelId: string;
  cleared: number;
  clearedAt: string | null;
  messageIds: string[];
}

/**
 * Limpa as últimas até 100 mensagens do canal via soft delete em lote.
 * Permissão: `message:delete_any` (ADMIN/OWNER). Mantém `replyToId` das
 * respostas para que o preview vire "Mensagem apagada", mas `listChannelMessages`
 * ignora mensagens com `clearedAt` preenchido.
 */
export async function clearChannelMessages(input: {
  channelId: string;
  userId: string;
}): Promise<ClearChannelResult> {
  const channel = await prisma.channel.findUnique({
    where: { id: input.channelId },
    select: { id: true, guildId: true },
  });
  if (!channel) {
    throw new NotFoundError("Canal não encontrado");
  }
  await assertGuildPermission(
    channel.guildId,
    input.userId,
    PERMISSIONS.MESSAGE_DELETE_ANY
  );

  const rows = await prisma.message.findMany({
    where: { channelId: input.channelId, clearedAt: null },
    orderBy: { createdAt: "desc" },
    take: CHANNEL_CLEAR_LIMIT,
    select: { id: true },
  });
  if (rows.length === 0) {
    return {
      channelId: input.channelId,
      cleared: 0,
      clearedAt: null,
      messageIds: [],
    };
  }

  const clearedAt = new Date();
  const messageIds = rows.map((row) => row.id);
  await prisma.message.updateMany({
    where: { id: { in: messageIds }, clearedAt: null },
    data: {
      deletedAt: clearedAt,
      deletedById: input.userId,
      clearedAt,
    },
  });
  logger.info(
    {
      audit: "channel.clear",
      actorId: input.userId,
      guildId: channel.guildId,
      channelId: input.channelId,
      cleared: messageIds.length,
      limit: CHANNEL_CLEAR_LIMIT,
    },
    "Mensagens do canal limpas"
  );
  return {
    channelId: input.channelId,
    cleared: messageIds.length,
    clearedAt: clearedAt.toISOString(),
    messageIds,
  };
}

export async function toggleMessageReaction(input: {
  channelId: string;
  messageId: string;
  userId: string;
  emoji: string;
}): Promise<MessageDTO> {
  await assertChannelMembership(input.channelId, input.userId);

  const emoji = input.emoji.trim();
  if (!emoji) {
    throw new ValidationError("Emoji é obrigatório");
  }

  const message = await prisma.message.findUnique({
    where: { id: input.messageId },
    include: MESSAGE_QUERY_INCLUDE,
  });
  if (!message || message.channelId !== input.channelId) {
    throw new NotFoundError("Mensagem não encontrada");
  }
  if (message.deletedAt) {
    throw new ConflictError("Mensagem apagada não recebe reações");
  }

  const existing = await prisma.reaction.findUnique({
    where: {
      messageId_userId_emoji: {
        messageId: input.messageId,
        userId: input.userId,
        emoji,
      },
    },
  });
  if (existing) {
    await prisma.reaction.delete({ where: { id: existing.id } });
  } else {
    await prisma.reaction.create({
      data: { messageId: input.messageId, userId: input.userId, emoji },
    });
  }

  const updated = await prisma.message.findUnique({
    where: { id: input.messageId },
    include: MESSAGE_QUERY_INCLUDE,
  });
  if (!updated) {
    throw new NotFoundError("Mensagem não encontrada");
  }
  return toMessageDTO(updated);
}

export interface ChannelUnreadCounts {
  unreadCount: number;
  mentionCount: number;
}

function normalizeMentionKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function contentMentionsIdentifiers(content: string, identifiers: Set<string>): boolean {
  if (!content || identifiers.size === 0) return false;
  const pattern = /(^|[^\p{L}\p{N}_])@([\p{L}\p{N}_]{2,30})(?![\p{L}\p{N}_])/gu;
  for (const match of content.matchAll(pattern)) {
    const username = match[2];
    if (username && identifiers.has(normalizeMentionKey(username))) return true;
  }
  return false;
}

/**
 * Calcula unread/mention por canal para um usuário. O baseline é o último
 * ChannelRead ou, na ausência dele, o joinedAt do ChannelMember.
 */
export async function getChannelUnreadCounts(
  userId: string,
  channelIds: string[]
): Promise<Record<string, ChannelUnreadCounts>> {
  const result: Record<string, ChannelUnreadCounts> = {};
  if (channelIds.length === 0) return result;

  const [user, reads, memberships] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, displayName: true },
    }),
    prisma.channelRead.findMany({
      where: { userId, channelId: { in: channelIds } },
      select: { channelId: true, lastReadAt: true },
    }),
    prisma.channelMember.findMany({
      where: { userId, channelId: { in: channelIds } },
      select: { channelId: true, joinedAt: true },
    }),
  ]);

  if (!user || memberships.length === 0) return result;

  const identifiers = new Set<string>();
  if (user.username) identifiers.add(normalizeMentionKey(user.username));
  if (user.displayName) identifiers.add(normalizeMentionKey(user.displayName));

  const readByChannel = new Map(reads.map((r) => [r.channelId, r.lastReadAt]));
  const baselineByChannel = new Map<string, Date>();
  for (const membership of memberships) {
    baselineByChannel.set(
      membership.channelId,
      readByChannel.get(membership.channelId) ?? membership.joinedAt
    );
    result[membership.channelId] = { unreadCount: 0, mentionCount: 0 };
  }
  if (baselineByChannel.size === 0) return result;

  const minBaseline = new Date(
    Math.min(...[...baselineByChannel.values()].map((d) => d.getTime()))
  );
  const messages = await prisma.message.findMany({
    where: {
      channelId: { in: [...baselineByChannel.keys()] },
      authorId: { not: userId },
      deletedAt: null,
      createdAt: { gt: minBaseline },
    },
    select: { channelId: true, content: true, createdAt: true },
  });

  for (const message of messages) {
    const baseline = baselineByChannel.get(message.channelId);
    if (!baseline || message.createdAt <= baseline) continue;
    const entry = result[message.channelId];
    if (!entry) continue;
    entry.unreadCount += 1;
    if (contentMentionsIdentifiers(message.content, identifiers)) {
      entry.mentionCount += 1;
    }
  }
  return result;
}

export async function markChannelRead(
  userId: string,
  channelId: string,
  input: { lastReadMessageId?: string } = {}
): Promise<{ channelId: string; guildId: string } & ChannelUnreadCounts> {
  await assertChannelMembership(channelId, userId);
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { guildId: true, members: { select: { userId: true } } },
  });
  if (!channel) throw new NotFoundError("Canal não encontrado");

  let lastReadAt = new Date();
  let lastReadMessageId: string | null = null;
  if (input.lastReadMessageId) {
    const message = await prisma.message.findUnique({
      where: { id: input.lastReadMessageId },
      select: { id: true, channelId: true, createdAt: true },
    });
    if (message && message.channelId === channelId) {
      lastReadAt = message.createdAt;
      lastReadMessageId = message.id;
    }
  }

  await prisma.channelRead.upsert({
    where: { channelId_userId: { channelId, userId } },
    create: { channelId, userId, lastReadAt, lastReadMessageId },
    update: { lastReadAt, lastReadMessageId },
  });

  return { channelId, guildId: channel.guildId, unreadCount: 0, mentionCount: 0 };
}

/** Recalcula e envia contadores de unread/mention para os membros do canal. */
export async function notifyChannelUnread(channelId: string): Promise<void> {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: {
      id: true,
      guildId: true,
      members: { select: { userId: true } },
    },
  });
  if (!channel) return;
  await Promise.all(
    channel.members.map(async (member) => {
      const counts = await getChannelUnreadCounts(member.userId, [channelId]);
      const entry = counts[channelId] ?? { unreadCount: 0, mentionCount: 0 };
      emitUserEvent(member.userId, "channel:unread", {
        channelId,
        guildId: channel.guildId,
        ...entry,
      });
    })
  );
}

export async function listGuildsForUser(userId: string) {
  const guilds = await prisma.guild.findMany({
    where: {
      OR: [
        { ownerId: userId },
        { members: { some: { userId } } },
        { channels: { some: { members: { some: { userId } } } } },
      ],
    },
    select: {
      id: true,
      slug: true,
      name: true,
      description: true,
      iconUrl: true,
      ownerId: true,
      createdAt: true,
      updatedAt: true,
      channels: {
        select: { id: true, name: true, topic: true, type: true, categoryId: true },
        orderBy: { createdAt: "asc" },
      },
      categories: {
        select: {
          id: true,
          name: true,
          icon: true,
          position: true,
          channels: {
            select: { id: true, name: true, topic: true, type: true, categoryId: true },
            orderBy: { createdAt: "asc" },
          },
        },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      },
    },
    orderBy: { createdAt: "asc" },
  });

  if (guilds.length === 0) return [];

  const memberships = await prisma.guildMember.findMany({
    where: { userId, guildId: { in: guilds.map((g) => g.id) } },
    select: { guildId: true, role: true },
  });
  const roleByGuild = new Map<string, GuildRole>(
    memberships.map((m) => [m.guildId, normalizeRole(m.role)])
  );

  // Fallback legado: quem ainda só tem ChannelMember recebe o maior papel dos canais.
  const missingIds = guilds
    .filter((g) => g.ownerId !== userId && !roleByGuild.has(g.id))
    .map((g) => g.id);
  if (missingIds.length > 0) {
    const legacyRows = await prisma.channelMember.findMany({
      where: { userId, channel: { guildId: { in: missingIds } } },
      select: { role: true, channel: { select: { guildId: true } } },
    });
    for (const row of legacyRows) {
      const guildId = row.channel.guildId;
      const raw = normalizeRole(row.role);
      const role: GuildRole = raw === "OWNER" ? "ADMIN" : raw;
      const current = roleByGuild.get(guildId);
      if (!current || roleRank(role) > roleRank(current)) {
        roleByGuild.set(guildId, role);
      }
    }
  }

  const channelIds = guilds.flatMap((guild) => guild.channels.map((c) => c.id));
  const unreadByChannel = await getChannelUnreadCounts(userId, channelIds);

  return guilds.map((guild) => {
    const role: GuildRole =
      guild.ownerId === userId
        ? "OWNER"
        : (roleByGuild.get(guild.id) ?? "MEMBER");
    const withCounts = <T extends { id: string }>(channel: T) => ({
      ...channel,
      ...(unreadByChannel[channel.id] ?? { unreadCount: 0, mentionCount: 0 }),
    });
    return {
      ...guild,
      channels: guild.channels.map(withCounts),
      categories: (guild.categories ?? []).map((category) => ({
        ...category,
        channels: category.channels.map(withCounts),
      })),
      role,
      permissions: permissionsForRole(role),
    };
  });
}

export async function getGuildForUser(
  userId: string,
  guildIdOrSlug: string
) {
  const guild = await resolveGuildByIdOrSlug(guildIdOrSlug);
  const role = await resolveGuildRole(guild, userId);
  if (!role) {
    throw new ForbiddenError("Sem acesso a este servidor");
  }
  const [channels, categories] = await Promise.all([
    prisma.channel.findMany({
      where: { guildId: guild.id },
      select: { id: true, name: true, topic: true, type: true, categoryId: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.channelCategory.findMany({
      where: { guildId: guild.id },
      select: {
        id: true,
        name: true,
        icon: true,
        position: true,
        channels: {
          select: { id: true, name: true, topic: true, type: true, categoryId: true },
          orderBy: { createdAt: "asc" },
        },
      },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    }),
  ]);
  const unreadByChannel = await getChannelUnreadCounts(
    userId,
    channels.map((channel) => channel.id)
  );
  const withCounts = <T extends { id: string }>(channel: T) => ({
    ...channel,
    ...(unreadByChannel[channel.id] ?? { unreadCount: 0, mentionCount: 0 }),
  });
  return {
    ...guild,
    channels: channels.map(withCounts),
    categories: categories.map((category) => ({
      ...category,
      channels: category.channels.map(withCounts),
    })),
    role,
    permissions: permissionsForRole(role),
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "P2002";
}

export async function createGuild(
  ownerId: string,
  input: CreateGuildInput
) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        const slug = await generateUniqueGuildSlug(
          input.name,
          async (candidate) => {
            const existing = await tx.guild.findUnique({
              where: { slug: candidate },
              select: { id: true },
            });
            return Boolean(existing);
          }
        );
        const guild = await tx.guild.create({
          data: {
            name: input.name,
            slug,
            description: input.description,
            iconUrl: input.iconUrl ?? null,
            ownerId,
          },
        });
        const category = await tx.channelCategory.create({
          data: { guildId: guild.id, name: "Canais", position: 0 },
        });
        const channel = await tx.channel.create({
          data: {
            guildId: guild.id,
            categoryId: category.id,
            name: "geral",
            topic: "Canal geral",
          },
        });
        await tx.guildMember.create({
          data: { guildId: guild.id, userId: ownerId, role: "OWNER" },
        });
        await tx.channelMember.create({
          data: { channelId: channel.id, userId: ownerId, role: "OWNER" },
        });
        return { guild, defaultCategory: category, defaultChannel: channel };
      });
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
    }
  }
  throw new ConflictError("Não foi possível gerar um slug único");
}

export async function createChannel(
  requesterId: string,
  input: CreateChannelInput
) {
  const { guild, role } = await assertGuildPermission(
    input.guildId,
    requesterId,
    PERMISSIONS.CHANNEL_CREATE
  );
  let categoryId: string | null = null;
  if (input.categoryId) {
    const category = await prisma.channelCategory.findUnique({
      where: { id: input.categoryId },
      select: { id: true, guildId: true },
    });
    if (!category || category.guildId !== guild.id) {
      throw new ValidationError("Categoria não encontrada neste servidor");
    }
    categoryId = category.id;
  } else {
    const category = await prisma.channelCategory.findFirst({
      where: { guildId: guild.id },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      select: { id: true },
    });
    if (category) {
      categoryId = category.id;
    } else {
      const createdCategory = await prisma.channelCategory.create({
        data: { guildId: guild.id, name: "Canais", position: 0 },
      });
      categoryId = createdCategory.id;
    }
  }

  const channel = await prisma.channel.create({
    data: {
      guildId: guild.id,
      categoryId,
      name: input.name,
      topic: input.topic,
      type: input.type,
    },
  });
  await prisma.channelMember.upsert({
    where: {
      channelId_userId: { channelId: channel.id, userId: requesterId },
    },
    create: { channelId: channel.id, userId: requesterId, role },
    update: {},
  });
  return channel;
}

export async function addChannelMember(
  requesterId: string,
  channelId: string,
  input: AddMemberInput
) {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { id: true, guildId: true },
  });
  if (!channel) {
    throw new NotFoundError("Canal não encontrado");
  }

  const { role: actorRole } = await assertGuildPermission(
    channel.guildId,
    requesterId,
    PERMISSIONS.MEMBER_ADD
  );

  const desiredRole = normalizeRole(input.role);
  if (desiredRole === "OWNER") {
    throw new ForbiddenError(
      "O papel OWNER só é definido pela transferência de propriedade"
    );
  }
  if (roleRank(desiredRole) > roleRank(actorRole)) {
    throw new ForbiddenError("Não é possível atribuir um papel acima do seu");
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true },
  });
  if (!targetUser) {
    throw new NotFoundError("Usuário não encontrado");
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.guildMember.findUnique({
      where: { guildId_userId: { guildId: channel.guildId, userId: input.userId } },
      select: { role: true },
    });
    let guildRole: GuildRole;
    if (existing) {
      guildRole = normalizeRole(existing.role);
    } else {
      await tx.guildMember.create({
        data: {
          guildId: channel.guildId,
          userId: input.userId,
          role: desiredRole,
        },
      });
      guildRole = desiredRole;
    }

    return tx.channelMember.upsert({
      where: {
        channelId_userId: { channelId, userId: input.userId },
      },
      create: { channelId, userId: input.userId, role: guildRole },
      update: { role: guildRole },
    });
  });
}

export interface ChannelMemberDTO {
  userId: string;
  role: GuildRole;
  displayName: string;
  username: string;
  avatarUrl: string | null;
  color: string | null;
  status: PresenceStatus;
  lastSeenAt: string | null;
}

type MemberUserRow = {
  displayName: string;
  username: string;
  avatarUrl: string | null;
  nameColor: string | null;
  status: string;
  lastSeenAt: Date | null;
} | null;

function toMemberDTO(
  userId: string,
  role: string,
  user: MemberUserRow
): ChannelMemberDTO {
  const snapshot = presence.resolve(userId, user?.status, user?.lastSeenAt);
  return {
    userId,
    role: normalizeRole(role),
    displayName: user?.displayName ?? "",
    username: user?.username ?? "",
    avatarUrl: user?.avatarUrl ?? null,
    color: user?.nameColor ?? null,
    status: snapshot.status,
    lastSeenAt: snapshot.lastSeenAt,
  };
}

export async function listChannelMembers(
  channelId: string,
  userId: string
): Promise<{ members: ChannelMemberDTO[] }> {
  await assertChannelMembership(channelId, userId);

  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { guildId: true },
  });
  if (!channel) {
    throw new NotFoundError("Canal não encontrado");
  }

  const rows = await prisma.channelMember.findMany({
    where: { channelId },
    include: {
      user: {
        select: {
          displayName: true,
          username: true,
          avatarUrl: true,
          nameColor: true,
          status: true,
          lastSeenAt: true,
        },
      },
    },
    orderBy: [{ role: "asc" }, { user: { username: "asc" } }],
  });

  const guildMembers = await prisma.guildMember.findMany({
    where: {
      guildId: channel.guildId,
      userId: { in: rows.map((row) => row.userId) },
    },
    select: { userId: true, role: true },
  });
  const roleByUser = new Map<string, GuildRole>(
    guildMembers.map((m) => [m.userId, normalizeRole(m.role)])
  );

  return {
    members: rows.map((m) =>
      toMemberDTO(
        m.userId,
        roleByUser.get(m.userId) ?? m.role,
        m.user as MemberUserRow
      )
    ),
  };
}

/** GET /guilds/:id/members — todos os membros do servidor com papel de guild. */
export async function listGuildMembers(
  guildIdOrSlug: string,
  userId: string
): Promise<{ members: ChannelMemberDTO[] }> {
  const { guild } = await assertGuildMembership(guildIdOrSlug, userId);

  const rows = await prisma.guildMember.findMany({
    where: { guildId: guild.id },
    include: {
      user: {
        select: {
          displayName: true,
          username: true,
          avatarUrl: true,
          nameColor: true,
          status: true,
          lastSeenAt: true,
        },
      },
    },
  });

  const members = rows.map((m) =>
    toMemberDTO(m.userId, m.role, m.user as MemberUserRow)
  );

  // Legado: garante o dono na listagem mesmo sem linha em GuildMember.
  if (!members.some((m) => m.userId === guild.ownerId)) {
    const owner = await prisma.user.findUnique({
      where: { id: guild.ownerId },
      select: {
        displayName: true,
        username: true,
        avatarUrl: true,
        nameColor: true,
        status: true,
        lastSeenAt: true,
      },
    });
    members.push(toMemberDTO(guild.ownerId, "OWNER", owner as MemberUserRow));
  }

  members.sort((a, b) => {
    const diff = roleRank(b.role) - roleRank(a.role);
    return diff !== 0 ? diff : a.username.localeCompare(b.username);
  });

  return { members };
}

export async function updateGuild(
  actorId: string,
  guildIdOrSlug: string,
  input: UpdateGuildInput
) {
  const access = await assertGuildPermission(
    guildIdOrSlug,
    actorId,
    PERMISSIONS.GUILD_UPDATE
  );
  const guildId = access.guild.id;
  if (input.slug !== undefined) {
    if (!isValidGuildSlug(input.slug)) {
      throw new ValidationError("Slug inválido");
    }
    const existing = await prisma.guild.findUnique({
      where: { slug: input.slug },
      select: { id: true },
    });
    if (existing && existing.id !== guildId) {
      throw new ConflictError("Slug já está em uso");
    }
  }
  let guild;
  try {
    guild = await prisma.guild.update({
      where: { id: guildId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.slug !== undefined ? { slug: input.slug } : {}),
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
        ...(input.iconUrl !== undefined ? { iconUrl: input.iconUrl } : {}),
      },
      select: {
        id: true,
        slug: true,
        name: true,
        description: true,
        iconUrl: true,
        ownerId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new ConflictError("Slug já está em uso");
    }
    throw err;
  }
  emitGuildEvent(guildId, "guild:updated", {
    id: guild.id,
    guildId: guild.id,
    slug: guild.slug,
    name: guild.name,
    description: guild.description,
    iconUrl: guild.iconUrl,
    guild,
  });
  return guild;
}

export async function deleteGuild(actorId: string, guildIdOrSlug: string) {
  const access = await assertGuildPermission(
    guildIdOrSlug,
    actorId,
    PERMISSIONS.GUILD_DELETE
  );
  const guildId = access.guild.id;
  await prisma.guild.delete({ where: { id: guildId } });
  emitGuildEvent(guildId, "guild:deleted", { id: guildId, guildId });
  return { id: guildId };
}

export async function updateChannel(
  actorId: string,
  channelId: string,
  input: UpdateChannelInput
) {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { id: true, guildId: true },
  });
  if (!channel) {
    throw new NotFoundError("Canal não encontrado");
  }
  await assertGuildPermission(
    channel.guildId,
    actorId,
    PERMISSIONS.CHANNEL_UPDATE
  );
  if (input.categoryId !== undefined && input.categoryId !== null) {
    const category = await prisma.channelCategory.findUnique({
      where: { id: input.categoryId },
      select: { id: true, guildId: true },
    });
    if (!category || category.guildId !== channel.guildId) {
      throw new ValidationError("Categoria não encontrada neste servidor");
    }
  }
  return prisma.channel.update({
    where: { id: channelId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.topic !== undefined ? { topic: input.topic } : {}),
      ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
    },
  });
}

export async function createChannelCategory(
  actorId: string,
  guildIdOrSlug: string,
  input: { name: string; icon?: string | null }
) {
  const { guild } = await assertGuildPermission(
    guildIdOrSlug,
    actorId,
    PERMISSIONS.CHANNEL_CREATE
  );
  const last = await prisma.channelCategory.findFirst({
    where: { guildId: guild.id },
    orderBy: { position: "desc" },
    select: { position: true },
  });
  return prisma.channelCategory.create({
    data: {
      guildId: guild.id,
      name: input.name.trim(),
      icon: input.icon?.trim() || null,
      position: (last?.position ?? -1) + 1,
    },
  });
}

export async function updateChannelCategory(
  actorId: string,
  guildIdOrSlug: string,
  categoryId: string,
  input: { name?: string; icon?: string | null; position?: number }
) {
  const { guild } = await assertGuildPermission(
    guildIdOrSlug,
    actorId,
    PERMISSIONS.CHANNEL_UPDATE
  );
  const category = await prisma.channelCategory.findUnique({
    where: { id: categoryId },
    select: { id: true, guildId: true },
  });
  if (!category || category.guildId !== guild.id) {
    throw new NotFoundError("Categoria não encontrada");
  }

  if (input.position !== undefined) {
    const siblings = await prisma.channelCategory.findMany({
      where: { guildId: guild.id },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      select: { id: true },
    });
    const order = siblings.map((item) => item.id).filter((id) => id !== categoryId);
    const targetIndex = Math.min(Math.max(input.position, 0), order.length);
    order.splice(targetIndex, 0, categoryId);
    await prisma.$transaction(
      order.map((id, index) =>
        prisma.channelCategory.update({
          where: { id },
          data: { position: index },
        })
      )
    );
  }

  if (input.name !== undefined || input.icon !== undefined) {
    return prisma.channelCategory.update({
      where: { id: categoryId },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.icon !== undefined ? { icon: input.icon?.trim() || null } : {}),
      },
    });
  }
  const updated = await prisma.channelCategory.findUnique({
    where: { id: categoryId },
  });
  if (!updated) throw new NotFoundError("Categoria não encontrada");
  return updated;
}

export async function deleteChannelCategory(
  actorId: string,
  guildIdOrSlug: string,
  categoryId: string
) {
  const { guild } = await assertGuildPermission(
    guildIdOrSlug,
    actorId,
    PERMISSIONS.CHANNEL_DELETE
  );
  const category = await prisma.channelCategory.findUnique({
    where: { id: categoryId },
    select: { id: true, guildId: true },
  });
  if (!category || category.guildId !== guild.id) {
    throw new NotFoundError("Categoria não encontrada");
  }
  await prisma.$transaction([
    prisma.channel.updateMany({
      where: { categoryId },
      data: { categoryId: null },
    }),
    prisma.channelCategory.delete({ where: { id: categoryId } }),
  ]);
  return { id: categoryId, guildId: guild.id };
}

export async function reorderChannelCategories(
  actorId: string,
  guildIdOrSlug: string,
  order: string[]
) {
  const { guild } = await assertGuildPermission(
    guildIdOrSlug,
    actorId,
    PERMISSIONS.CHANNEL_UPDATE
  );
  const categories = await prisma.channelCategory.findMany({
    where: { guildId: guild.id },
    select: { id: true },
  });
  const known = new Set(categories.map((category) => category.id));
  if (
    order.length !== known.size ||
    new Set(order).size !== order.length ||
    order.some((id) => !known.has(id))
  ) {
    throw new ValidationError("Ordem de categorias inválida");
  }
  await prisma.$transaction(
    order.map((id, index) =>
      prisma.channelCategory.update({
        where: { id },
        data: { position: index },
      })
    )
  );
  return { guildId: guild.id, order };
}

export async function deleteChannel(actorId: string, channelId: string) {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { id: true, guildId: true },
  });
  if (!channel) {
    throw new NotFoundError("Canal não encontrado");
  }
  await assertGuildPermission(
    channel.guildId,
    actorId,
    PERMISSIONS.CHANNEL_DELETE
  );
  await prisma.channel.delete({ where: { id: channelId } });
  return { id: channelId, guildId: channel.guildId };
}

export interface TransferOwnershipResult {
  guildId: string;
  previousOwnerId: string;
  newOwnerId: string;
  previousOwnerRole: "ADMIN";
  newOwnerRole: "OWNER";
}

/**
 * Transfere a propriedade do servidor de forma atômica.
 * Regras: só o owner atual; alvo precisa existir e ser membro; não pode ser o próprio.
 * Antigo owner vira ADMIN; novo owner vira OWNER e ganha acesso a todos os canais.
 */
export async function transferGuildOwnership(
  actorId: string,
  guildIdOrSlug: string,
  input: TransferOwnershipInput
): Promise<TransferOwnershipResult> {
  const newOwnerId = input.userId;

  const result = await prisma.$transaction(async (tx) => {
    const guild = await resolveGuildByIdOrSlug(guildIdOrSlug, tx);
    const guildId = guild.id;
    if (guild.ownerId !== actorId) {
      throw new ForbiddenError("Apenas o dono pode transferir a propriedade");
    }
    if (newOwnerId === actorId) {
      throw new ValidationError("Você já é o dono deste servidor");
    }

    const targetUser = await tx.user.findUnique({
      where: { id: newOwnerId },
      select: { id: true },
    });
    if (!targetUser) {
      throw new NotFoundError("Usuário não encontrado");
    }

    const targetRole = await resolveGuildRole(guild, newOwnerId, tx);
    if (!targetRole) {
      throw new ValidationError("O novo dono precisa ser membro do servidor");
    }

    await tx.guild.update({
      where: { id: guildId },
      data: { ownerId: newOwnerId },
    });

    await tx.guildMember.upsert({
      where: { guildId_userId: { guildId, userId: actorId } },
      create: { guildId, userId: actorId, role: "ADMIN" },
      update: { role: "ADMIN" },
    });
    await tx.guildMember.upsert({
      where: { guildId_userId: { guildId, userId: newOwnerId } },
      create: { guildId, userId: newOwnerId, role: "OWNER" },
      update: { role: "OWNER" },
    });

    const channels = await tx.channel.findMany({
      where: { guildId },
      select: { id: true },
    });
    for (const channel of channels) {
      // Antigo owner mantém acesso onde já estava, agora como ADMIN.
      await tx.channelMember.updateMany({
        where: { channelId: channel.id, userId: actorId },
        data: { role: "ADMIN" },
      });
      // Novo owner tem acesso a todos os canais do servidor.
      await tx.channelMember.upsert({
        where: {
          channelId_userId: { channelId: channel.id, userId: newOwnerId },
        },
        create: { channelId: channel.id, userId: newOwnerId, role: "OWNER" },
        update: { role: "OWNER" },
      });
    }

    return {
      guildId,
      previousOwnerId: actorId,
      newOwnerId,
      previousOwnerRole: "ADMIN" as const,
      newOwnerRole: "OWNER" as const,
    };
  });

  emitGuildEvent(result.guildId, "guild:owner-transferred", result);
  return result;
}

/** PATCH /guilds/:id/members/:userId — promove/rebaixa com hierarquia. */
export async function updateGuildMemberRole(
  actorId: string,
  guildIdOrSlug: string,
  targetUserId: string,
  input: UpdateMemberRoleInput
) {
  const newRole: GuildRole = normalizeRole(input.role);

  const result = await prisma.$transaction(async (tx) => {
    const guild = await resolveGuildByIdOrSlug(guildIdOrSlug, tx);
    const guildId = guild.id;

    const actorRole = await resolveGuildRole(guild, actorId, tx);
    if (!actorRole) {
      throw new ForbiddenError("Sem acesso a este servidor");
    }
    if (!hasPermission(actorRole, PERMISSIONS.MEMBER_ROLE)) {
      throw new ForbiddenError("Sem permissão para esta ação");
    }
    if (actorId === targetUserId) {
      throw new ForbiddenError("Você não pode alterar seu próprio papel");
    }

    let currentRole: GuildRole | null = null;
    if (targetUserId === guild.ownerId) {
      currentRole = "OWNER";
    } else {
      const membership = await tx.guildMember.findUnique({
        where: { guildId_userId: { guildId, userId: targetUserId } },
        select: { role: true },
      });
      if (membership) {
        currentRole = normalizeRole(membership.role);
      } else {
        const legacy = await tx.channelMember.findFirst({
          where: { userId: targetUserId, channel: { guildId } },
          select: { role: true },
        });
        if (!legacy) {
          throw new NotFoundError("Membro não encontrado");
        }
        const legacyRole = normalizeRole(legacy.role);
        currentRole = legacyRole === "OWNER" ? "ADMIN" : legacyRole;
      }
    }

    if (!canManageRole(actorRole, currentRole, newRole)) {
      throw new ForbiddenError("Sem permissão para alterar este papel");
    }

    await tx.guildMember.upsert({
      where: { guildId_userId: { guildId, userId: targetUserId } },
      create: { guildId, userId: targetUserId, role: newRole },
      update: { role: newRole },
    });
    await tx.channelMember.updateMany({
      where: { userId: targetUserId, channel: { guildId } },
      data: { role: newRole },
    });

    return {
      guildId,
      userId: targetUserId,
      role: newRole,
      previousRole: currentRole,
    };
  });

  emitGuildEvent(result.guildId, "guild:member-updated", {
    guildId: result.guildId,
    userId: result.userId,
    role: result.role,
  });
  return result;
}

/** DELETE /guilds/:id/members/:userId — remove do servidor e de todos os canais. */
export async function removeGuildMember(
  actorId: string,
  guildIdOrSlug: string,
  targetUserId: string
) {
  const result = await prisma.$transaction(async (tx) => {
    const guild = await resolveGuildByIdOrSlug(guildIdOrSlug, tx);
    const guildId = guild.id;

    const actorRole = await resolveGuildRole(guild, actorId, tx);
    if (!actorRole) {
      throw new ForbiddenError("Sem acesso a este servidor");
    }
    if (!hasPermission(actorRole, PERMISSIONS.MEMBER_REMOVE)) {
      throw new ForbiddenError("Sem permissão para esta ação");
    }
    if (targetUserId === guild.ownerId) {
      throw new ForbiddenError(
        "O dono não pode ser removido; transfira a propriedade antes"
      );
    }

    let targetRole: GuildRole | null = null;
    const membership = await tx.guildMember.findUnique({
      where: { guildId_userId: { guildId, userId: targetUserId } },
      select: { role: true },
    });
    if (membership) {
      targetRole = normalizeRole(membership.role);
    } else {
      const legacy = await tx.channelMember.findFirst({
        where: { userId: targetUserId, channel: { guildId } },
        select: { role: true },
      });
      if (!legacy) {
        throw new NotFoundError("Membro não encontrado");
      }
      const legacyRole = normalizeRole(legacy.role);
      targetRole = legacyRole === "OWNER" ? "ADMIN" : legacyRole;
    }

    if (
      actorId !== targetUserId &&
      actorRole !== "OWNER" &&
      roleRank(targetRole) >= roleRank(actorRole)
    ) {
      throw new ForbiddenError(
        "Não é possível remover um membro de papel igual ou superior"
      );
    }

    await tx.guildMember.deleteMany({
      where: { guildId, userId: targetUserId },
    });
    await tx.channelMember.deleteMany({
      where: { userId: targetUserId, channel: { guildId } },
    });

    return { guildId, userId: targetUserId, role: targetRole };
  });

  emitGuildEvent(result.guildId, "guild:member-removed", {
    guildId: result.guildId,
    userId: targetUserId,
  });
  emitUserEvent(targetUserId, "guild:member-removed", {
    guildId: result.guildId,
    userId: targetUserId,
  });
  removeUserFromGuildRoom(targetUserId, result.guildId);

  return result;
}

/** 410 Gone: convite expirado ou com usos esgotados. */
export class InviteExpiredError extends ApiError {
  constructor(message = "Convite expirado") {
    super(message, 410, "INVITE_EXPIRED");
  }
}

export async function createInvite(
  actorId: string,
  guildIdOrSlug: string,
  input?: { expiresInHours?: number; maxUses?: number }
) {
  const access = await assertGuildPermission(
    guildIdOrSlug,
    actorId,
    PERMISSIONS.INVITE_CREATE
  );
  const expiresInHours = input?.expiresInHours ?? 168;
  const invite = await prisma.invite.create({
    data: {
      token: randomBytes(24).toString("hex"),
      guildId: access.guild.id,
      createdById: actorId,
      expiresAt: new Date(Date.now() + expiresInHours * 3600_000),
      maxUses: input?.maxUses ?? null,
    },
  });
  return { ...invite, guildSlug: access.guild.slug };
}

export async function listGuildInvites(
  actorId: string,
  guildIdOrSlug: string
) {
  const access = await assertGuildPermission(
    guildIdOrSlug,
    actorId,
    PERMISSIONS.INVITE_CREATE
  );
  const invites = await prisma.invite.findMany({
    where: { guildId: access.guild.id },
    orderBy: { createdAt: "desc" },
  });
  return invites.map((invite) => ({
    ...invite,
    guildSlug: access.guild.slug,
  }));
}

export async function getInviteInfo(token: string) {
  const invite = await prisma.invite.findUnique({
    where: { token },
    include: { guild: true },
  });
  if (!invite) {
    throw new NotFoundError("Convite não encontrado");
  }
  const members = await prisma.channelMember.groupBy({
    by: ["userId"],
    where: { channel: { guildId: invite.guildId } },
  });
  return {
    id: invite.guild.id,
    slug: invite.guild.slug,
    name: invite.guild.name,
    description: invite.guild.description,
    iconUrl: invite.guild.iconUrl,
    memberCount: members.length,
    expiresAt: invite.expiresAt.toISOString(),
  };
}

export async function acceptInvite(
  userId: string,
  token: string
): Promise<{ guildId: string; guildSlug: string; firstChannelId: string }> {
  const invite = await prisma.invite.findUnique({
    where: { token },
    include: { guild: { select: { slug: true } } },
  });
  if (!invite) {
    throw new NotFoundError("Convite não encontrado");
  }
  if (invite.expiresAt < new Date()) {
    throw new InviteExpiredError("Convite expirado");
  }
  if (invite.maxUses != null && invite.uses >= invite.maxUses) {
    throw new InviteExpiredError("Convite esgotado");
  }

  const channels = await prisma.channel.findMany({
    where: { guildId: invite.guildId },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  if (channels.length === 0) {
    throw new NotFoundError("Servidor sem canais");
  }
  const guildSlug = invite.guild?.slug ?? invite.guildId;

  return prisma.$transaction(async (tx) => {
    // Papel no servidor: cria como MEMBER se ainda não existir (idempotente).
    const guildMember = await tx.guildMember.upsert({
      where: { guildId_userId: { guildId: invite.guildId, userId } },
      create: { guildId: invite.guildId, userId, role: "MEMBER" },
      update: {},
      select: { role: true },
    });
    const role = normalizeRole(guildMember.role);

    for (const ch of channels) {
      await tx.channelMember.upsert({
        where: { channelId_userId: { channelId: ch.id, userId } },
        create: { channelId: ch.id, userId, role },
        update: { role },
      });
    }
    await tx.invite.update({
      where: { id: invite.id },
      data: { uses: { increment: 1 } },
    });

    return {
      guildId: invite.guildId,
      guildSlug,
      firstChannelId: channels[0].id,
    };
  });
}
