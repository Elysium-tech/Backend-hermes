import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../database/prisma", () => ({
  prisma: {
    channel: { findUnique: vi.fn() },
    channelMember: { findUnique: vi.fn() },
    guild: { findUnique: vi.fn() },
    guildMember: { findUnique: vi.fn() },
    message: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  },
}));

import { prisma } from "../database/prisma";
import {
  deleteChannelMessage,
  editChannelMessage,
  sendChannelMessage,
  toMessageDTO,
} from "./realtime.service";
import { ForbiddenError } from "../@types/errors/forbidden-error";
import { ConflictError } from "../@types/errors/conflict-error";
import { ValidationError } from "../@types/errors/validation-error";
import { NotFoundError } from "../@types/errors/not-found-error";
import { editMessageBodySchema } from "./realtime.schema";

const author = { displayName: "Jonas", username: "jonas", avatarUrl: null, nameColor: null };
const baseMessage = {
  id: "msg-1",
  channelId: "ch-1",
  authorId: "user-author",
  clientMessageId: "client-1",
  content: "original",
  kind: "TEXT",
  audioUrl: null,
  audioDurationMs: null,
  createdAt: new Date("2026-12-31T12:00:00Z"),
  updatedAt: new Date("2026-12-31T12:00:00Z"),
  editedAt: null,
  deletedAt: null,
  deletedById: null,
  author,
  channel: { guildId: "g-1" },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.channel.findUnique).mockResolvedValue({ id: "ch-1" } as any);
  vi.mocked(prisma.channelMember.findUnique).mockResolvedValue({ id: "m-1" } as any);
  vi.mocked(prisma.guild.findUnique).mockResolvedValue({
    id: "g-1",
    ownerId: "user-owner",
  } as any);
  vi.mocked(prisma.guildMember.findUnique).mockResolvedValue(null);
});

describe("editChannelMessage", () => {
  it("autor edita mensagem de texto e define editedAt", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue(baseMessage as any);
    vi.mocked(prisma.message.update).mockResolvedValue({
      ...baseMessage,
      content: "editada",
      editedAt: new Date("2027-01-01T10:00:00Z"),
    } as any);

    const result = await editChannelMessage({
      channelId: "ch-1",
      messageId: "msg-1",
      userId: "user-author",
      content: "  editada  ",
    });

    expect(prisma.message.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "msg-1" },
        data: expect.objectContaining({ content: "editada", editedAt: expect.any(Date) }),
      })
    );
    expect(result.content).toBe("editada");
    expect(result.editedAt).toBe("2027-01-01T10:00:00.000Z");
    expect(result.deleted).toBe(false);
  });

  it("rejeita edição de mensagem de outro autor", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue(baseMessage as any);
    await expect(
      editChannelMessage({
        channelId: "ch-1",
        messageId: "msg-1",
        userId: "user-other",
        content: "hack",
      })
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(prisma.message.update).not.toHaveBeenCalled();
  });

  it("rejeita edição de mensagem apagada", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      ...baseMessage,
      deletedAt: new Date(),
    } as any);
    await expect(
      editChannelMessage({
        channelId: "ch-1",
        messageId: "msg-1",
        userId: "user-author",
        content: "editada",
      })
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("rejeita edição de mensagem de áudio", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      ...baseMessage,
      kind: "AUDIO",
      audioUrl: "/media/audio/a.webm",
    } as any);
    await expect(
      editChannelMessage({
        channelId: "ch-1",
        messageId: "msg-1",
        userId: "user-author",
        content: "editada",
      })
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("404 para mensagem de outro canal/inexistente", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      ...baseMessage,
      channelId: "ch-2",
    } as any);
    await expect(
      editChannelMessage({
        channelId: "ch-1",
        messageId: "msg-1",
        userId: "user-author",
        content: "editada",
      })
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("deleteChannelMessage", () => {
  it("autor apaga própria mensagem com soft delete", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue(baseMessage as any);
    vi.mocked(prisma.message.update).mockResolvedValue({
      ...baseMessage,
      deletedAt: new Date("2027-01-01T11:00:00Z"),
      deletedById: "user-author",
    } as any);

    const result = await deleteChannelMessage({
      channelId: "ch-1",
      messageId: "msg-1",
      userId: "user-author",
    });

    expect(prisma.message.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          deletedAt: expect.any(Date),
          deletedById: "user-author",
        }),
      })
    );
    expect(result.deleted).toBe(true);
    expect(result.content).toBe("");
  });

  it("membro comum não apaga mensagem de outro", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue(baseMessage as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "MEMBER" } as any);
    await expect(
      deleteChannelMessage({ channelId: "ch-1", messageId: "msg-1", userId: "user-other" })
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(prisma.message.update).not.toHaveBeenCalled();
  });

  it("ADMIN apaga mensagem de outro membro", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue(baseMessage as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "ADMIN" } as any);
    vi.mocked(prisma.message.update).mockResolvedValue({
      ...baseMessage,
      content: "segredo",
      audioUrl: "/media/audio/a.webm",
      deletedAt: new Date(),
      deletedById: "user-admin",
    } as any);

    const result = await deleteChannelMessage({
      channelId: "ch-1",
      messageId: "msg-1",
      userId: "user-admin",
    });

    expect(prisma.message.update).toHaveBeenCalled();
    expect(result.deleted).toBe(true);
    expect(result.content).toBe("");
    expect(result.audioUrl).toBeNull();
  });

  it("OWNER apaga mensagem de outro membro", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue(baseMessage as any);
    vi.mocked(prisma.message.update).mockResolvedValue({
      ...baseMessage,
      deletedAt: new Date(),
      deletedById: "user-owner",
    } as any);
    await expect(
      deleteChannelMessage({ channelId: "ch-1", messageId: "msg-1", userId: "user-owner" })
    ).resolves.toMatchObject({ deleted: true, deletedById: "user-owner" });
  });

  it("é idempotente para mensagem já apagada", async () => {
    const deletedAt = new Date("2027-01-01T11:00:00Z");
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      ...baseMessage,
      deletedAt,
      deletedById: "user-author",
    } as any);
    const result = await deleteChannelMessage({
      channelId: "ch-1",
      messageId: "msg-1",
      userId: "user-other",
    });
    expect(result.deleted).toBe(true);
    expect(prisma.message.update).not.toHaveBeenCalled();
  });
});

describe("sendChannelMessage com replyToId", () => {
  it("persiste replyToId de mensagem do mesmo canal e retorna preview", async () => {
    const replyAuthor = { displayName: "Ana", username: "ana", avatarUrl: null, nameColor: "#fff" };
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      id: "msg-original",
      channelId: "ch-1",
    } as any);
    vi.mocked(prisma.message.create).mockResolvedValue({
      ...baseMessage,
      id: "msg-reply",
      content: "resposta",
      replyToId: "msg-original",
      replyTo: { ...baseMessage, id: "msg-original", content: "contexto", author: replyAuthor },
      author,
    } as any);

    const result = await sendChannelMessage({
      channelId: "ch-1",
      authorId: "user-author",
      content: "resposta",
      clientMessageId: "client-reply",
      replyToId: "msg-original",
    });

    expect(prisma.message.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ replyToId: "msg-original" }),
      })
    );
    expect(result.message.replyTo).toMatchObject({
      id: "msg-original",
      content: "contexto",
      authorDisplayName: "Ana",
      deleted: false,
    });
  });

  it("rejeita replyToId de outro canal", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      id: "msg-outro",
      channelId: "ch-2",
    } as any);
    await expect(
      sendChannelMessage({
        channelId: "ch-1",
        authorId: "user-author",
        content: "resposta",
        clientMessageId: "client-reply",
        replyToId: "msg-outro",
      })
    ).rejects.toBeInstanceOf(ValidationError);
    expect(prisma.message.create).not.toHaveBeenCalled();
  });

  it("preview de resposta apagada não vaza o conteúdo original", () => {
    const dto = toMessageDTO({
      ...baseMessage,
      replyTo: {
        id: "msg-original",
        authorId: "user-ana",
        content: "segredo",
        deletedAt: new Date(),
        author: { displayName: "Ana", username: "ana" },
      },
    });
    expect(dto.replyTo).toMatchObject({ id: "msg-original", content: "", deleted: true });
  });
});

describe("toMessageDTO e schema de edição", () => {
  it("não vaza conteúdo/áudio de mensagem apagada", () => {
    const dto = toMessageDTO({
      ...baseMessage,
      content: "texto secreto",
      audioUrl: "/media/audio/a.webm",
      audioDurationMs: 1000,
      deletedAt: new Date("2027-01-01T11:00:00Z"),
      deletedById: "user-author",
    });
    expect(dto.deleted).toBe(true);
    expect(dto.content).toBe("");
    expect(dto.audioUrl).toBeNull();
    expect(dto.audioDurationMs).toBeNull();
  });

  it("valida conteúdo de edição", () => {
    expect(editMessageBodySchema.safeParse({ content: " ok " }).success).toBe(true);
    expect(editMessageBodySchema.safeParse({ content: "   " }).success).toBe(false);
    expect(editMessageBodySchema.safeParse({ content: "a".repeat(2001) }).success).toBe(false);
  });
});
