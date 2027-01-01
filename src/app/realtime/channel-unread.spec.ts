import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../database/prisma", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    channel: { findUnique: vi.fn() },
    channelMember: { findUnique: vi.fn(), findMany: vi.fn() },
    channelRead: { findMany: vi.fn(), upsert: vi.fn() },
    message: { findMany: vi.fn(), findUnique: vi.fn() },
  },
}));

vi.mock("./events", () => ({
  emitGuildEvent: vi.fn(),
  emitUserEvent: vi.fn(),
  removeUserFromGuildRoom: vi.fn(),
}));

import { prisma } from "../database/prisma";
import { emitUserEvent } from "./events";
import { getChannelUnreadCounts, markChannelRead, notifyChannelUnread } from "./realtime.service";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    username: "ana_lima",
    displayName: "Ana Lima",
  } as any);
  vi.mocked(prisma.channelMember.findMany).mockResolvedValue([
    { channelId: "ch-1", joinedAt: new Date("2027-01-01T10:00:00Z") },
  ] as any);
  vi.mocked(prisma.channelRead.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.channelMember.findUnique).mockResolvedValue({ id: "m-1" } as any);
  vi.mocked(prisma.channel.findUnique).mockResolvedValue({
    id: "ch-1",
    guildId: "g-1",
    members: [{ userId: "user-1" }, { userId: "user-2" }],
  } as any);
});

describe("getChannelUnreadCounts", () => {
  it("conta mensagens após o último read, ignora próprias/apagadas e detecta menções", async () => {
    vi.mocked(prisma.channelRead.findMany).mockResolvedValue([
      { channelId: "ch-1", lastReadAt: new Date("2027-01-01T12:00:00Z") },
    ] as any);
    vi.mocked(prisma.message.findMany).mockResolvedValue([
      {
        channelId: "ch-1",
        content: "mensagem normal",
        createdAt: new Date("2027-01-01T12:01:00Z"),
      },
      {
        channelId: "ch-1",
        content: "oi @ana_lima, olha isso",
        createdAt: new Date("2027-01-01T12:02:00Z"),
      },
      {
        channelId: "ch-1",
        content: "oi @ANA_LIMA, segunda menção",
        createdAt: new Date("2027-01-01T12:03:00Z"),
      },
    ] as any);

    const counts = await getChannelUnreadCounts("user-1", ["ch-1"]);
    expect(counts["ch-1"]).toEqual({ unreadCount: 3, mentionCount: 2 });
    expect(prisma.message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ authorId: { not: "user-1" }, deletedAt: null }),
      })
    );
  });

  it("usa joinedAt quando ainda não existe ChannelRead e descarta mensagens antigas", async () => {
    vi.mocked(prisma.message.findMany).mockResolvedValue([
      {
        channelId: "ch-1",
        content: "antes de entrar",
        createdAt: new Date("2027-01-01T09:59:00Z"),
      },
      {
        channelId: "ch-1",
        content: "depois de entrar",
        createdAt: new Date("2027-01-01T10:01:00Z"),
      },
    ] as any);
    const counts = await getChannelUnreadCounts("user-1", ["ch-1"]);
    expect(counts["ch-1"]).toEqual({ unreadCount: 1, mentionCount: 0 });
  });

  it("retorna vazio sem memberships/canais", async () => {
    expect(await getChannelUnreadCounts("user-1", [])).toEqual({});
    vi.mocked(prisma.channelMember.findMany).mockResolvedValue([] as any);
    expect(await getChannelUnreadCounts("user-1", ["ch-1"])).toEqual({});
  });
});

describe("markChannelRead", () => {
  it("faz upsert do read usando createdAt da última mensagem informada", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      id: "msg-1",
      channelId: "ch-1",
      createdAt: new Date("2027-01-01T13:00:00Z"),
    } as any);
    const res = await markChannelRead("user-1", "ch-1", { lastReadMessageId: "msg-1" });
    expect(prisma.channelRead.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { channelId_userId: { channelId: "ch-1", userId: "user-1" } },
        update: {
          lastReadAt: new Date("2027-01-01T13:00:00Z"),
          lastReadMessageId: "msg-1",
        },
      })
    );
    expect(res).toMatchObject({ unreadCount: 0, mentionCount: 0, channelId: "ch-1" });
  });

  it("ignora lastReadMessageId de outro canal", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      id: "msg-outro",
      channelId: "ch-2",
      createdAt: new Date("2027-01-01T13:00:00Z"),
    } as any);
    await markChannelRead("user-1", "ch-1", { lastReadMessageId: "msg-outro" });
    expect(prisma.channelRead.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ lastReadMessageId: null }),
      })
    );
  });
});

describe("notifyChannelUnread", () => {
  it("emite channel:unread para cada membro do canal", async () => {
    vi.mocked(prisma.message.findMany).mockResolvedValue([] as any);
    await notifyChannelUnread("ch-1");
    expect(emitUserEvent).toHaveBeenCalledWith(
      "user-1",
      "channel:unread",
      expect.objectContaining({ channelId: "ch-1", guildId: "g-1", unreadCount: 0 })
    );
    expect(emitUserEvent).toHaveBeenCalledWith(
      "user-2",
      "channel:unread",
      expect.objectContaining({ channelId: "ch-1" })
    );
  });
});
