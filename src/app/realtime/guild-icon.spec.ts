import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma, mockEmit } = vi.hoisted(() => {
  const guild = {
    id: "g-1",
    slug: "cla-do-cafe",
    name: "Clã do Café",
    description: null,
    iconUrl: null as string | null,
    ownerId: "u-1",
    createdAt: new Date("2027-01-01T00:00:00.000Z"),
    updatedAt: new Date("2027-01-01T00:00:00.000Z"),
  };

  const prisma = {
    guild: {
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    channel: {
      create: vi.fn(),
    },
    channelCategory: {
      create: vi.fn(),
    },
    guildMember: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    channelMember: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(prisma)),
  };

  return {
    mockPrisma: prisma,
    mockEmit: vi.fn(),
    guild,
  };
});

vi.mock("../database/prisma", () => ({ prisma: mockPrisma }));
vi.mock("./events", () => ({
  getRealtimeIO: () => ({ to: () => ({ emit: mockEmit }) }),
  setRealtimeIO: vi.fn(),
  emitGuildEvent: (_guildId: string, event: string, payload: unknown) => mockEmit(event, payload),
}));

import { createGuildSchema, updateGuildSchema } from "./realtime.schema";
import { createGuild, updateGuild } from "./realtime.service";

describe("Guild iconUrl (Item 1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.channelCategory.create.mockResolvedValue({ id: "cat-1" });
  });

  it("createGuildSchema aceita /media/image/<uuid> válido, vazio/null e rejeita URLs externas", () => {
    const validPath = "/media/image/11111111-2222-3333-4444-555555555555.png";
    expect(
      createGuildSchema.parse({ name: "Hermes", iconUrl: ` ${validPath} ` }),
    ).toEqual({ name: "Hermes", iconUrl: validPath });

    expect(createGuildSchema.parse({ name: "Hermes", iconUrl: "   " })).toEqual({
      name: "Hermes",
      iconUrl: null,
    });

    expect(createGuildSchema.parse({ name: "Hermes", iconUrl: null })).toEqual({
      name: "Hermes",
      iconUrl: null,
    });

    expect(
      createGuildSchema.safeParse({ name: "Hermes", iconUrl: "https://cdn.example/icon.png" })
        .success,
    ).toBe(false);
    expect(
      createGuildSchema.safeParse({ name: "Hermes", iconUrl: "javascript:alert(1)" }).success,
    ).toBe(false);
    expect(
      createGuildSchema.safeParse({ name: "Hermes", iconUrl: "data:image/png;base64,abc" })
        .success,
    ).toBe(false);
  });

  it("updateGuildSchema aceita atualização de /media/image/<uuid> e remoção (null / vazio)", () => {
    const validWebp = "/media/image/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.webp";
    expect(updateGuildSchema.parse({ iconUrl: validWebp })).toEqual({
      iconUrl: validWebp,
    });
    expect(updateGuildSchema.parse({ iconUrl: "" })).toEqual({ iconUrl: null });
    expect(updateGuildSchema.parse({ iconUrl: null })).toEqual({ iconUrl: null });
    expect(
      updateGuildSchema.safeParse({ iconUrl: "https://example.com/a.png" }).success,
    ).toBe(false);
  });

  it("createGuild persiste iconUrl quando informado", async () => {
    mockPrisma.guild.findUnique.mockResolvedValue(null);
    mockPrisma.guild.create.mockResolvedValue({
      id: "g-1",
      slug: "hermes",
      name: "Hermes",
      description: null,
      iconUrl: "https://cdn.example/hermes.png",
      ownerId: "u-1",
    });
    mockPrisma.channel.create.mockResolvedValue({ id: "ch-1", guildId: "g-1", name: "geral" });

    const created = await createGuild("u-1", {
      name: "Hermes",
      iconUrl: "https://cdn.example/hermes.png",
    });

    expect(mockPrisma.guild.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: "Hermes",
        iconUrl: "https://cdn.example/hermes.png",
        ownerId: "u-1",
      }),
    });
    expect(created.guild.iconUrl).toBe("https://cdn.example/hermes.png");
  });

  it("updateGuild atualiza e remove iconUrl e emite guild:updated", async () => {
    mockPrisma.guild.findUnique.mockResolvedValue({
      id: "g-1",
      slug: "hermes",
      name: "Hermes",
      description: null,
      iconUrl: "https://cdn.example/old.png",
      ownerId: "u-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mockPrisma.guild.update.mockResolvedValue({
      id: "g-1",
      slug: "hermes",
      name: "Hermes",
      description: null,
      iconUrl: null,
      ownerId: "u-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const updated = await updateGuild("u-1", "g-1", { iconUrl: null });

    expect(mockPrisma.guild.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "g-1" },
        data: { iconUrl: null },
      }),
    );
    expect(updated.iconUrl).toBeNull();
    expect(mockEmit).toHaveBeenCalledWith(
      "guild:updated",
      expect.objectContaining({ id: "g-1", iconUrl: null }),
    );
  });
});
