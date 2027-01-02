import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../database/prisma", () => ({
  prisma: {
    guild: { findUnique: vi.fn() },
    guildMember: { findUnique: vi.fn() },
    channelMember: { findFirst: vi.fn() },
    channel: { findMany: vi.fn(), findFirst: vi.fn() },
    user: { findFirst: vi.fn() },
    message: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}));

import { prisma } from "../database/prisma";
import { searchGuildMessages } from "./realtime.service";
import { messageSearchQuerySchema } from "./realtime.schema";
import { ForbiddenError } from "../@types/errors/forbidden-error";
import { NotFoundError } from "../@types/errors/not-found-error";
import { ValidationError } from "../@types/errors/validation-error";

const guild = {
  id: "g-1",
  slug: "arcadium",
  name: "Arcadium",
  description: null,
  iconUrl: null,
  ownerId: "owner-1",
};

const messageRow = (overrides: Record<string, unknown> = {}) => ({
  id: "msg-1",
  channelId: "ch-1",
  authorId: "user-1",
  clientMessageId: "c-1",
  content: "olá mundo https://example.com",
  kind: "TEXT",
  createdAt: new Date("2027-01-02T12:00:00Z"),
  updatedAt: new Date("2027-01-02T12:00:00Z"),
  attachments: [],
  channel: { name: "geral" },
  author: { displayName: "Ana", username: "ana", avatarUrl: null, nameColor: null },
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
  vi.mocked(prisma.guildMember.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.channel.findMany).mockResolvedValue([
    { id: "ch-1", name: "geral" },
    { id: "ch-2", name: "jogos" },
  ] as any);
  vi.mocked(prisma.channel.findFirst).mockResolvedValue({ id: "ch-1" } as any);
  vi.mocked(prisma.user.findFirst).mockResolvedValue({ username: "bruno" } as any);
  vi.mocked(prisma.message.findUnique).mockResolvedValue({
    id: "msg-2",
    channelId: "ch-1",
    createdAt: new Date("2027-01-02T13:00:00Z"),
  } as any);
  vi.mocked(prisma.message.findMany).mockResolvedValue([messageRow()] as any);
});

describe("messageSearchQuerySchema", () => {
  it("valida filtros e limite padrão", () => {
    expect(
      messageSearchQuerySchema.safeParse({
        q: "oi",
        channelId: "ch-1",
        from: "@ana",
        mentions: "@bruno",
        has: "link,image",
      }).success
    ).toBe(true);
    expect(messageSearchQuerySchema.parse({}).limit).toBe(25);
    expect(messageSearchQuerySchema.safeParse({ limit: 99 }).success).toBe(false);
  });
});

describe("searchGuildMessages", () => {
  it("busca nos canais acessíveis e devolve resultados com channelName", async () => {
    const res = await searchGuildMessages({
      guildIdOrSlug: "arcadium",
      userId: "owner-1",
      q: "olá",
    });

    expect(prisma.channel.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          guildId: "g-1",
          members: { some: { userId: "owner-1" } },
        },
      })
    );
    const call = vi.mocked(prisma.message.findMany).mock.calls[0][0] as any;
    expect(call.where.AND).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          channelId: { in: ["ch-1", "ch-2"] },
          deletedAt: null,
          clearedAt: null,
        }),
        expect.objectContaining({ content: { contains: "olá", mode: "insensitive" } }),
      ])
    );
    expect(res.results[0]).toMatchObject({ id: "msg-1", channelName: "geral" });
  });

  it("compõe filtros from/in/has/mentions no mesmo where", async () => {
    await searchGuildMessages({
      guildIdOrSlug: "g-1",
      userId: "owner-1",
      channelId: "ch-1",
      from: "@ana",
      mentions: "@bruno",
      has: "link,image,audio,file",
    });

    const call = vi.mocked(prisma.message.findMany).mock.calls[0][0] as any;
    expect(prisma.channel.findMany).toHaveBeenCalled();
    expect(call.where.AND).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channelId: { in: ["ch-1"] } }),
        expect.objectContaining({
          OR: expect.arrayContaining([
            { authorId: "ana" },
            { author: { username: { equals: "ana", mode: "insensitive" } } },
            { author: { displayName: { equals: "ana", mode: "insensitive" } } },
          ]),
        }),
        expect.objectContaining({
          content: { contains: "@bruno", mode: "insensitive" },
        }),
        expect.objectContaining({ attachments: { some: { type: "IMAGE" } } }),
        expect.objectContaining({
          OR: expect.arrayContaining([{ kind: "AUDIO" }, { audioUrl: { not: null } }]),
        }),
        expect.objectContaining({
          OR: expect.arrayContaining([{ attachments: { some: {} } }]),
        }),
      ])
    );
    expect(call.where.AND.some((clause: any) => clause.OR?.some((o: any) => o.content?.contains === "http://"))).toBe(true);
  });

  it("usa cursor de busca e monta nextCursor quando há mais resultados", async () => {
    const rows = Array.from({ length: 3 }, (_, idx) =>
      messageRow({ id: `msg-${idx + 1}`, clientMessageId: `c-${idx}` })
    );
    vi.mocked(prisma.message.findMany).mockResolvedValue(rows as any);
    const res = await searchGuildMessages({
      guildIdOrSlug: "g-1",
      userId: "owner-1",
      q: "oi",
      cursor: "msg-2",
      limit: 2,
    });
    const call = vi.mocked(prisma.message.findMany).mock.calls[0][0] as any;
    expect(call.take).toBe(3);
    expect(call.where.AND).toEqual(
      expect.arrayContaining([
        { createdAt: { lt: new Date("2027-01-02T13:00:00Z") } },
      ])
    );
    expect(res.results).toHaveLength(2);
    expect(res.nextCursor).toBe("msg-2");
  });

  it("exige acesso ao canal específico (403/404)", async () => {
    vi.mocked(prisma.channel.findMany).mockResolvedValue([
      { id: "ch-1", name: "geral" },
    ] as any);
    await expect(
      searchGuildMessages({ guildIdOrSlug: "g-1", userId: "owner-1", channelId: "ch-2" })
    ).rejects.toBeInstanceOf(ForbiddenError);

    vi.mocked(prisma.channel.findFirst).mockResolvedValue(null);
    await expect(
      searchGuildMessages({ guildIdOrSlug: "g-1", userId: "owner-1", channelId: "ch-x" })
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("retorna vazio quando não há canais acessíveis", async () => {
    vi.mocked(prisma.channel.findMany).mockResolvedValue([] as any);
    const res = await searchGuildMessages({ guildIdOrSlug: "g-1", userId: "owner-1" });
    expect(res).toEqual({ results: [], nextCursor: null });
    expect(prisma.message.findMany).not.toHaveBeenCalled();
  });

  it("rejeita cursor de outro canal/inexistente", async () => {
    vi.mocked(prisma.message.findUnique).mockResolvedValue({
      id: "msg-x",
      channelId: "ch-outro",
      createdAt: new Date(),
    } as any);
    await expect(
      searchGuildMessages({ guildIdOrSlug: "g-1", userId: "owner-1", cursor: "msg-x" })
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
