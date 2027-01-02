import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../database/prisma", () => ({
  prisma: {
    channel: { findUnique: vi.fn() },
    channelMember: { findUnique: vi.fn() },
    message: { findUnique: vi.fn() },
    reaction: {
      findUnique: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

import { prisma } from "../database/prisma";
import {
  toggleMessageReaction,
  toMessageDTO,
} from "./realtime.service";
import { toggleReactionBodySchema } from "./realtime.schema";
import { ConflictError } from "../@types/errors/conflict-error";
import { ForbiddenError } from "../@types/errors/forbidden-error";
import { NotFoundError } from "../@types/errors/not-found-error";

const author = {
  displayName: "Jonas",
  username: "jonas",
  avatarUrl: null,
  nameColor: null,
};

const baseMessage = {
  id: "msg-1",
  channelId: "ch-1",
  authorId: "user-author",
  clientMessageId: "client-1",
  content: "original",
  kind: "TEXT",
  audioUrl: null,
  audioDurationMs: null,
  attachments: [],
  reactions: [],
  createdAt: new Date("2026-12-31T12:00:00Z"),
  updatedAt: new Date("2026-12-31T12:00:00Z"),
  editedAt: null,
  deletedAt: null,
  deletedById: null,
  author,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.channel.findUnique).mockResolvedValue({ id: "ch-1" } as any);
  vi.mocked(prisma.channelMember.findUnique).mockResolvedValue({ id: "m-1" } as any);
  vi.mocked(prisma.reaction.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.reaction.create).mockResolvedValue({ id: "r-1" } as any);
  vi.mocked(prisma.reaction.delete).mockResolvedValue({ id: "r-1" } as any);
});

describe("toMessageDTO reações", () => {
  it("agrega reações por emoji com contagem e userIds na ordem de criação", () => {
    const dto = toMessageDTO({
      ...baseMessage,
      reactions: [
        { emoji: "👍", userId: "u-1" },
        { emoji: "❤️", userId: "u-2" },
        { emoji: "👍", userId: "u-3" },
      ],
    });
    expect(dto.reactions).toEqual([
      { emoji: "👍", count: 2, userIds: ["u-1", "u-3"] },
      { emoji: "❤️", count: 1, userIds: ["u-2"] },
    ]);
  });

  it("não expõe reações de mensagem apagada", () => {
    const dto = toMessageDTO({
      ...baseMessage,
      deletedAt: new Date(),
      reactions: [{ emoji: "👍", userId: "u-1" }],
    });
    expect(dto.deleted).toBe(true);
    expect(dto.reactions).toEqual([]);
  });
});

describe("toggleMessageReaction", () => {
  it("adiciona reação quando o usuário ainda não reagiu", async () => {
    vi.mocked(prisma.message.findUnique)
      .mockResolvedValueOnce(baseMessage as any)
      .mockResolvedValueOnce({
        ...baseMessage,
        reactions: [{ emoji: "🔥", userId: "user-1" }],
      } as any);

    const result = await toggleMessageReaction({
      channelId: "ch-1",
      messageId: "msg-1",
      userId: "user-1",
      emoji: "🔥",
    });

    expect(prisma.reaction.create).toHaveBeenCalledWith({
      data: { messageId: "msg-1", userId: "user-1", emoji: "🔥" },
    });
    expect(prisma.reaction.delete).not.toHaveBeenCalled();
    expect(result.reactions).toEqual([
      { emoji: "🔥", count: 1, userIds: ["user-1"] },
    ]);
  });

  it("remove reação quando o usuário já havia reagido com o mesmo emoji", async () => {
    vi.mocked(prisma.reaction.findUnique).mockResolvedValue({
      id: "r-1",
    } as any);
    vi.mocked(prisma.message.findUnique)
      .mockResolvedValueOnce(baseMessage as any)
      .mockResolvedValueOnce(baseMessage as any);

    const result = await toggleMessageReaction({
      channelId: "ch-1",
      messageId: "msg-1",
      userId: "user-1",
      emoji: "👍",
    });

    expect(prisma.reaction.delete).toHaveBeenCalledWith({
      where: { id: "r-1" },
    });
    expect(prisma.reaction.create).not.toHaveBeenCalled();
    expect(result.reactions).toEqual([]);
  });

  it("rejeita reação em mensagem apagada", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      ...baseMessage,
      deletedAt: new Date(),
    } as any);

    await expect(
      toggleMessageReaction({
        channelId: "ch-1",
        messageId: "msg-1",
        userId: "user-1",
        emoji: "👍",
      })
    ).rejects.toBeInstanceOf(ConflictError);
    expect(prisma.reaction.create).not.toHaveBeenCalled();
  });

  it("exige membership no canal", async () => {
    vi.mocked(prisma.channelMember.findUnique).mockResolvedValue(null);

    await expect(
      toggleMessageReaction({
        channelId: "ch-1",
        messageId: "msg-1",
        userId: "user-outro",
        emoji: "👍",
      })
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(prisma.message.findUnique).not.toHaveBeenCalled();
  });

  it("rejeita mensagem de outro canal/inexistente", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      ...baseMessage,
      channelId: "ch-2",
    } as any);

    await expect(
      toggleMessageReaction({
        channelId: "ch-1",
        messageId: "msg-1",
        userId: "user-1",
        emoji: "👍",
      })
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("toggleReactionBodySchema", () => {
  it("aceita emoji válido e rejeita vazio/longo demais", () => {
    expect(toggleReactionBodySchema.safeParse({ emoji: "👍" }).success).toBe(true);
    expect(toggleReactionBodySchema.safeParse({ emoji: "  🎉  " }).success).toBe(true);
    expect(toggleReactionBodySchema.safeParse({ emoji: "   " }).success).toBe(false);
    expect(toggleReactionBodySchema.safeParse({ emoji: "x".repeat(33) }).success).toBe(false);
  });
});
