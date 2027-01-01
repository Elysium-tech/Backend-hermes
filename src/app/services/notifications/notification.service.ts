import type { Server } from "socket.io";
import webpush from "web-push";
import { env } from "../../config";
import { prisma } from "../../database/prisma";
import { logger } from "../../../shared/logger";
import { ValidationError } from "../../@types/errors/validation-error";
import type { MessageDTO } from "../../realtime/realtime.service";

export interface UpsertPushSubscriptionInput {
  provider?: "WEB_PUSH" | "FCM";
  endpoint: string;
  keys?: {
    p256dh: string;
    auth: string;
  };
  deviceToken?: string;
  platform?: string;
  userAgent?: string;
}

export interface MessageNotificationPayload {
  messageId: string;
  channelId: string;
  guildId: string;
  channelName: string;
  guildName: string;
  guildIconUrl: string | null;
  authorId: string;
  authorDisplayName: string;
  authorUsername: string;
  authorAvatarUrl: string | null;
  content: string;
  kind: string;
  url: string;
  createdAt: string;
}

let vapidConfiguredKey: string | null = null;

export function roomForUser(userId: string): string {
  return `user:${userId}`;
}

export function getVapidConfig(): {
  enabled: boolean;
  publicKey: string | null;
  privateKey: string | null;
  subject: string;
} {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim() || null;
  const privateKey = env.VAPID_PRIVATE_KEY?.trim() || null;
  return {
    enabled: Boolean(publicKey && privateKey),
    publicKey,
    privateKey,
    subject: env.VAPID_SUBJECT,
  };
}

export function ensureVapidConfigured(): boolean {
  const config = getVapidConfig();
  if (!config.enabled || !config.publicKey || !config.privateKey) {
    return false;
  }
  const cacheKey = `${config.subject}|${config.publicKey}|${config.privateKey}`;
  if (vapidConfiguredKey !== cacheKey) {
    webpush.setVapidDetails(config.subject, config.publicKey, config.privateKey);
    vapidConfiguredKey = cacheKey;
  }
  return true;
}

export async function upsertPushSubscription(
  userId: string,
  input: UpsertPushSubscriptionInput
) {
  const provider = input.provider ?? "WEB_PUSH";
  if (provider === "WEB_PUSH" && (!input.keys?.p256dh || !input.keys?.auth)) {
    throw new ValidationError(
      "Chaves p256dh e auth são obrigatórias para Web Push"
    );
  }

  return prisma.pushSubscription.upsert({
    where: { endpoint: input.endpoint },
    create: {
      userId,
      provider,
      endpoint: input.endpoint,
      p256dh: input.keys?.p256dh ?? null,
      auth: input.keys?.auth ?? null,
      deviceToken: input.deviceToken ?? null,
      platform: input.platform ?? null,
      userAgent: input.userAgent ?? null,
    },
    update: {
      userId,
      provider,
      p256dh: input.keys?.p256dh ?? null,
      auth: input.keys?.auth ?? null,
      deviceToken: input.deviceToken ?? null,
      platform: input.platform ?? null,
      userAgent: input.userAgent ?? null,
    },
    select: {
      id: true,
      provider: true,
      endpoint: true,
      platform: true,
      updatedAt: true,
    },
  });
}

export async function removePushSubscription(userId: string, endpoint: string) {
  return prisma.pushSubscription.deleteMany({
    where: { userId, endpoint },
  });
}

export function buildMessageNotificationPayload(
  message: MessageDTO,
  channel: {
    id: string;
    name: string;
    guildId: string;
    guild: { name: string; iconUrl: string | null; slug: string };
  }
): MessageNotificationPayload {
  return {
    messageId: message.id,
    channelId: message.channelId,
    guildId: channel.guildId,
    channelName: channel.name,
    guildName: channel.guild.name,
    guildIconUrl: channel.guild.iconUrl ?? null,
    authorId: message.authorId,
    authorDisplayName:
      message.authorDisplayName ?? message.authorUsername ?? "Alguém",
    authorUsername: message.authorUsername ?? "",
    authorAvatarUrl: message.authorAvatarUrl ?? null,
    content: message.content,
    kind: message.kind,
    url: `/servers/${channel.guild.slug}/${channel.id}`,
    createdAt: message.createdAt,
  };
}

export async function notifyChannelMessage(
  io: Server,
  message: MessageDTO
): Promise<void> {
  const channel = await prisma.channel.findUnique({
    where: { id: message.channelId },
    select: {
      id: true,
      name: true,
      guildId: true,
      guild: { select: { name: true, iconUrl: true, slug: true } },
      members: {
        select: {
          userId: true,
          user: { select: { status: true } },
        },
      },
    },
  });

  if (!channel || !Array.isArray(channel.members)) return;

  const recipientIds = channel.members
    .filter(
      (member) =>
        member.userId !== message.authorId &&
        member.user?.status !== "DO_NOT_DISTURB"
    )
    .map((member) => member.userId);

  if (recipientIds.length === 0) return;

  const payload = buildMessageNotificationPayload(message, channel);

  for (const recipientId of recipientIds) {
    io.to(roomForUser(recipientId)).emit("notification:message", payload);
  }

  if (!ensureVapidConfigured()) return;

  const subscriptions = await prisma.pushSubscription.findMany({
    where: {
      userId: { in: recipientIds },
      provider: "WEB_PUSH",
      p256dh: { not: null },
      auth: { not: null },
    },
    select: {
      id: true,
      endpoint: true,
      p256dh: true,
      auth: true,
    },
  });

  if (subscriptions.length === 0) return;

  const serializedPayload = JSON.stringify(payload);
  await Promise.allSettled(
    subscriptions.map(async (sub) => {
      if (!sub.p256dh || !sub.auth) return;
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          serializedPayload,
          { TTL: 60 }
        );
      } catch (err: any) {
        const statusCode = err?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await prisma.pushSubscription
            .delete({ where: { id: sub.id } })
            .catch(() => undefined);
          return;
        }
        logger.warn(
          { err, subscriptionId: sub.id, statusCode },
          "Falha ao enviar Web Push"
        );
      }
    })
  );
}
