import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../database/prisma", () => ({
  prisma: {
    channel: { findUnique: vi.fn() },
    channelMember: { findUnique: vi.fn() },
    guild: { findUnique: vi.fn() },
    guildMember: { findUnique: vi.fn() },
    message: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("../../shared/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { prisma } from "../database/prisma";
import { logger } from "../../shared/logger";
import {
  CHANNEL_CLEAR_LIMIT,
  clearChannelMessages,
  listChannelMessages,
  toMessageDTO,
} from "./realtime.service";
import { ForbiddenError } from "../@types/errors/forbidden-error";
import { NotFoundError } from "../@types/errors/not-found-error";

const guild = { id: "g-1", ownerId: "owner-1" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.channel.findUnique).mockResolvedValue({
    id: "ch-1",
    guildId: "g-1",
  } as any);
  vi.mocked(prisma.channelMember.findUnique).mockResolvedValue({
    id: "cm-1",
  } as any);
  vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
  vi.mocked(prisma.guildMember.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.message.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.message.updateMany).mockResolvedValue({ count: 0 } as any);
});

describe("clearChannelMessages (/clear)", () => {
  it("limpa até 100 mensagens recentes via soft delete em lote e registra auditoria", async () => {
    vi.mocked(prisma.message.findMany).mockResolvedValue([
      { id: "m-2" },
      { id: "m-1" },
    ] as any);
    vi.mocked(prisma.message.updateMany).mockResolvedValue({ count: 2 } as any);

    const result = await clearChannelMessages({
      channelId: "ch-1",
      userId: "owner-1",
    });

    expect(prisma.message.findMany).toHaveBeenCalledWith({
      where: { channelId: "ch-1", clearedAt: null },
      orderBy: { createdAt: "desc" },
      take: CHANNEL_CLEAR_LIMIT,
      select: { id: true },
    });
    expect(CHANNEL_CLEAR_LIMIT).toBe(100);
    expect(prisma.message.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["m-2", "m-1"] }, clearedAt: null },
      data: {
        deletedAt: expect.any(Date),
        deletedById: "owner-1",
        clearedAt: expect.any(Date),
      },
    });
    expect(result).toMatchObject({
      channelId: "ch-1",
      cleared: 2,
      messageIds: ["m-2", "m-1"],
    });
    expect(result.clearedAt).toEqual(expect.any(String));
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        audit: "channel.clear",
        actorId: "owner-1",
        channelId: "ch-1",
        cleared: 2,
        limit: 100,
      }),
      expect.any(String)
    );
  });

  it("bloqueia MEMBER sem message:delete_any", async () => {
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({
      role: "MEMBER",
    } as any);

    await expect(
      clearChannelMessages({ channelId: "ch-1", userId: "user-2" })
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(prisma.message.findMany).not.toHaveBeenCalled();
    expect(prisma.message.updateMany).not.toHaveBeenCalled();
  });

  it("permite ADMIN", async () => {
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({
      role: "ADMIN",
    } as any);
    vi.mocked(prisma.message.findMany).mockResolvedValue([{ id: "m-1" }] as any);

    const result = await clearChannelMessages({
      channelId: "ch-1",
      userId: "admin-1",
    });
    expect(result.cleared).toBe(1);
    expect(prisma.message.updateMany).toHaveBeenCalled();
  });

  it("retorna cleared=0 sem update quando o canal está vazio", async () => {
    const result = await clearChannelMessages({
      channelId: "ch-1",
      userId: "owner-1",
    });
    expect(result).toEqual({
      channelId: "ch-1",
      cleared: 0,
      clearedAt: null,
      messageIds: [],
    });
    expect(prisma.message.updateMany).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("retorna 404 para canal inexistente", async () => {
    vi.mocked(prisma.channel.findUnique).mockResolvedValue(null);
    await expect(
      clearChannelMessages({ channelId: "ch-x", userId: "owner-1" })
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("histórico e respostas após /clear", () => {
  it("listChannelMessages filtra mensagens apagadas e limpas (deletedAt/clearedAt)", async () => {
    await listChannelMessages({ channelId: "ch-1", userId: "owner-1" });
    expect(prisma.message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          channelId: "ch-1",
          deletedAt: null,
          clearedAt: null,
        }),
      })
    );
  });

  it("preview de resposta para mensagem limpa vira Mensagem apagada", () => {
    const dto = toMessageDTO({
      id: "reply-1",
      channelId: "ch-1",
      authorId: "user-1",
      clientMessageId: "c-1",
      content: "resposta",
      createdAt: new Date(),
      updatedAt: new Date(),
      replyTo: {
        id: "cleared-1",
        authorId: "user-2",
        content: "conteúdo limpo",
        deletedAt: new Date(),
        author: { displayName: "Bruno", username: "bruno" },
      },
    });
    expect(dto.replyTo).toMatchObject({
      id: "cleared-1",
      content: "",
      deleted: true,
    });
  });
});
