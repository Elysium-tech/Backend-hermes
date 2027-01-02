import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendNotificationMock, setVapidDetailsMock, envMock, prismaMock } =
  vi.hoisted(() => ({
    sendNotificationMock: vi.fn(),
    setVapidDetailsMock: vi.fn(),
    envMock: {
      LOG_LEVEL: "silent",
      LOG_PRETTY: false,
      VAPID_PUBLIC_KEY: undefined as string | undefined,
      VAPID_PRIVATE_KEY: undefined as string | undefined,
      VAPID_SUBJECT: "mailto:no-reply@hermes.elysiummcz.qd.je",
    },
    prismaMock: {
      channel: { findUnique: vi.fn() },
      pushSubscription: {
        upsert: vi.fn(),
        deleteMany: vi.fn(),
        findMany: vi.fn(),
        delete: vi.fn(),
      },
    },
  }));

vi.mock("web-push", () => ({
  default: {
    setVapidDetails: setVapidDetailsMock,
    sendNotification: sendNotificationMock,
  },
}));

vi.mock("../../config", () => ({ env: envMock }));
vi.mock("../../database/prisma", () => ({ prisma: prismaMock }));

import {
  buildMessageNotificationPayload,
  notifyChannelMessage,
  roomForUser,
  upsertPushSubscription,
} from "./notification.service";
import type { MessageDTO } from "../../realtime/realtime.service";

const sampleMessage: MessageDTO = {
  id: "msg-1",
  channelId: "ch-1",
  authorId: "user-author",
  clientMessageId: "client-1",
  content: "Olá pessoal!",
  kind: "TEXT",
  audioUrl: null,
  audioDurationMs: null,
  attachments: [],
  reactions: [],
  createdAt: "2026-12-31T15:00:00.000Z",
  updatedAt: "2026-12-31T15:00:00.000Z",
  editedAt: null,
  deleted: false,
  deletedAt: null,
  deletedById: null,
  replyTo: null,
  authorDisplayName: "Jonas",
  authorUsername: "jonas",
  authorAvatarUrl: "https://cdn.example/avatar.png",
  authorColor: "#22c55e",
};

describe("notification.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envMock.VAPID_PUBLIC_KEY = undefined;
    envMock.VAPID_PRIVATE_KEY = undefined;
  });

  it("gera payload com avatar do autor, ícone do servidor e rota do canal", () => {
    const payload = buildMessageNotificationPayload(sampleMessage, {
      id: "ch-1",
      name: "geral",
      guildId: "guild-1",
      guild: { name: "Elysium", iconUrl: "https://cdn.example/guild.png", slug: "elysium" },
    });

    expect(payload).toEqual({
      messageId: "msg-1",
      channelId: "ch-1",
      guildId: "guild-1",
      channelName: "geral",
      guildName: "Elysium",
      guildIconUrl: "https://cdn.example/guild.png",
      authorId: "user-author",
      authorDisplayName: "Jonas",
      authorUsername: "jonas",
      authorAvatarUrl: "https://cdn.example/avatar.png",
      content: "Olá pessoal!",
      kind: "TEXT",
      url: "/servers/elysium/ch-1",
      createdAt: "2026-12-31T15:00:00.000Z",
    });
  });

  it("emite notification:message apenas para membros elegíveis (exclui autor e DND)", async () => {
    const emitMock = vi.fn();
    const toMock = vi.fn(() => ({ emit: emitMock }));
    const io = { to: toMock } as any;

    prismaMock.channel.findUnique.mockResolvedValue({
      id: "ch-1",
      name: "geral",
      guildId: "guild-1",
      guild: { name: "Elysium", iconUrl: null, slug: "elysium" },
      members: [
        { userId: "user-author", user: { status: "ONLINE" } },
        { userId: "user-dnd", user: { status: "DO_NOT_DISTURB" } },
        { userId: "user-ok-1", user: { status: "ONLINE" } },
        { userId: "user-ok-2", user: { status: "OFFLINE" } },
      ],
    });

    await notifyChannelMessage(io, sampleMessage);

    expect(toMock).toHaveBeenCalledTimes(2);
    expect(toMock).toHaveBeenCalledWith(roomForUser("user-ok-1"));
    expect(toMock).toHaveBeenCalledWith(roomForUser("user-ok-2"));
    expect(emitMock).toHaveBeenCalledWith(
      "notification:message",
      expect.objectContaining({
        authorDisplayName: "Jonas",
        authorAvatarUrl: "https://cdn.example/avatar.png",
        url: "/servers/elysium/ch-1",
      })
    );
    expect(prismaMock.pushSubscription.findMany).not.toHaveBeenCalled();
  });

  it("envia Web Push quando VAPID está configurado e remove inscrição 410 expirada", async () => {
    envMock.VAPID_PUBLIC_KEY = "pub-key";
    envMock.VAPID_PRIVATE_KEY = "priv-key";

    const io = { to: vi.fn(() => ({ emit: vi.fn() })) } as any;

    prismaMock.channel.findUnique.mockResolvedValue({
      id: "ch-1",
      name: "geral",
      guildId: "guild-1",
      guild: { name: "Elysium", iconUrl: null, slug: "elysium" },
      members: [{ userId: "user-ok", user: { status: "OFFLINE" } }],
    });
    prismaMock.pushSubscription.findMany.mockResolvedValue([
      {
        id: "sub-valid",
        endpoint: "https://push.example/1",
        p256dh: "p1",
        auth: "a1",
      },
      {
        id: "sub-gone",
        endpoint: "https://push.example/2",
        p256dh: "p2",
        auth: "a2",
      },
    ]);
    sendNotificationMock
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce({ statusCode: 410 });
    prismaMock.pushSubscription.delete.mockResolvedValue({});

    await notifyChannelMessage(io, sampleMessage);

    expect(setVapidDetailsMock).toHaveBeenCalledWith(
      "mailto:no-reply@hermes.elysiummcz.qd.je",
      "pub-key",
      "priv-key"
    );
    expect(sendNotificationMock).toHaveBeenCalledTimes(2);
    expect(prismaMock.pushSubscription.delete).toHaveBeenCalledWith({
      where: { id: "sub-gone" },
    });
  });

  it("rejeita inscrição WEB_PUSH sem chaves p256dh/auth", async () => {
    await expect(
      upsertPushSubscription("user-1", {
        provider: "WEB_PUSH",
        endpoint: "https://push.example/1",
      })
    ).rejects.toThrow("Chaves p256dh e auth são obrigatórias para Web Push");
  });
});
