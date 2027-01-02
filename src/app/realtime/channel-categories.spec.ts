import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../database/prisma", () => ({
  prisma: {
    guild: { findUnique: vi.fn() },
    guildMember: { findUnique: vi.fn() },
    channelMember: { findUnique: vi.fn(), findFirst: vi.fn(), upsert: vi.fn() },
    channel: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    channelCategory: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

import { prisma } from "../database/prisma";
import {
  createChannel,
  createChannelCategory,
  deleteChannelCategory,
  reorderChannelCategories,
  updateChannel,
  updateChannelCategory,
} from "./realtime.service";
import {
  createChannelCategorySchema,
  reorderChannelCategoriesSchema,
  updateChannelCategorySchema,
} from "./realtime.schema";
import { ForbiddenError } from "../@types/errors/forbidden-error";
import { ValidationError } from "../@types/errors/validation-error";

const guild = {
  id: "g-1",
  slug: "arcadium",
  name: "Arcadium",
  description: null,
  iconUrl: null,
  ownerId: "owner-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
  vi.mocked(prisma.guildMember.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.channelMember.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.$transaction).mockImplementation(async (arg: any) =>
    typeof arg === "function" ? arg(prisma) : Promise.all(arg)
  );
  vi.mocked(prisma.channel.updateMany).mockResolvedValue({ count: 1 } as any);
  vi.mocked(prisma.channelMember.upsert).mockResolvedValue({} as any);
  vi.mocked(prisma.channelCategory.update).mockResolvedValue({} as any);
  vi.mocked(prisma.channelCategory.delete).mockResolvedValue({ id: "cat-1" } as any);
});

describe("schemas de categoria de canais", () => {
  it("valida criação, atualização e ordenação", () => {
    expect(createChannelCategorySchema.safeParse({ name: " Jogos ", icon: "🎮" }).success).toBe(true);
    expect(createChannelCategorySchema.safeParse({ name: "J" }).success).toBe(false);
    expect(updateChannelCategorySchema.safeParse({ position: 2 }).success).toBe(true);
    expect(updateChannelCategorySchema.safeParse({}).success).toBe(false);
    expect(reorderChannelCategoriesSchema.safeParse({ order: ["a", "b"] }).success).toBe(true);
    expect(reorderChannelCategoriesSchema.safeParse({ order: [] }).success).toBe(false);
  });
});

describe("CRUD de categorias de canais", () => {
  it("cria categoria no fim da ordem com nome/ícone normalizados", async () => {
    vi.mocked(prisma.channelCategory.findFirst).mockResolvedValue({ position: 1 } as any);
    vi.mocked(prisma.channelCategory.create).mockResolvedValue({
      id: "cat-2",
      guildId: "g-1",
      name: "Jogos",
      icon: "🎮",
      position: 2,
    } as any);

    const result = await createChannelCategory("owner-1", "arcadium", {
      name: "  Jogos  ",
      icon: "🎮",
    });

    expect(prisma.channelCategory.create).toHaveBeenCalledWith({
      data: {
        guildId: "g-1",
        name: "Jogos",
        icon: "🎮",
        position: 2,
      },
    });
    expect(result).toMatchObject({ id: "cat-2", position: 2 });
  });

  it("exige permissão channel:create (MEMBER não cria categoria)", async () => {
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "MEMBER" } as any);
    await expect(
      createChannelCategory("member-1", "g-1", { name: "Jogos" })
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(prisma.channelCategory.create).not.toHaveBeenCalled();
  });

  it("renomeia/edita ícone da categoria", async () => {
    vi.mocked(prisma.channelCategory.findUnique).mockResolvedValue({
      id: "cat-1",
      guildId: "g-1",
    } as any);
    vi.mocked(prisma.channelCategory.update).mockResolvedValue({
      id: "cat-1",
      guildId: "g-1",
      name: "Novo nome",
      icon: null,
      position: 0,
    } as any);

    const result = await updateChannelCategory("owner-1", "arcadium", "cat-1", {
      name: "  Novo nome  ",
      icon: "   ",
    });

    expect(prisma.channelCategory.update).toHaveBeenCalledWith({
      where: { id: "cat-1" },
      data: { name: "Novo nome", icon: null },
    });
    expect(result.name).toBe("Novo nome");
  });

  it("reordena categoria movendo para a posição solicitada", async () => {
    vi.mocked(prisma.channelCategory.findUnique)
      .mockResolvedValueOnce({ id: "cat-c", guildId: "g-1" } as any)
      .mockResolvedValueOnce({ id: "cat-c", position: 0 } as any);
    vi.mocked(prisma.channelCategory.findMany).mockResolvedValue([
      { id: "cat-a" },
      { id: "cat-b" },
      { id: "cat-c" },
    ] as any);

    await updateChannelCategory("owner-1", "arcadium", "cat-c", { position: 0 });

    expect(prisma.channelCategory.update).toHaveBeenCalledTimes(3);
    expect(prisma.channelCategory.update).toHaveBeenCalledWith({
      where: { id: "cat-c" },
      data: { position: 0 },
    });
    expect(prisma.channelCategory.update).toHaveBeenCalledWith({
      where: { id: "cat-a" },
      data: { position: 1 },
    });
    expect(prisma.channelCategory.update).toHaveBeenCalledWith({
      where: { id: "cat-b" },
      data: { position: 2 },
    });
  });

  it("exclui categoria movendo os canais para Sem categoria", async () => {
    vi.mocked(prisma.channelCategory.findUnique).mockResolvedValue({
      id: "cat-1",
      guildId: "g-1",
    } as any);

    const result = await deleteChannelCategory("owner-1", "arcadium", "cat-1");

    expect(prisma.channel.updateMany).toHaveBeenCalledWith({
      where: { categoryId: "cat-1" },
      data: { categoryId: null },
    });
    expect(prisma.channelCategory.delete).toHaveBeenCalledWith({
      where: { id: "cat-1" },
    });
    expect(result).toEqual({ id: "cat-1", guildId: "g-1" });
  });

  it("reordena categorias validando que a ordem contém exatamente as categorias do servidor", async () => {
    vi.mocked(prisma.channelCategory.findMany).mockResolvedValue([
      { id: "cat-a" },
      { id: "cat-b" },
    ] as any);

    await reorderChannelCategories("owner-1", "arcadium", ["cat-b", "cat-a"]);
    expect(prisma.channelCategory.update).toHaveBeenCalledWith({
      where: { id: "cat-b" },
      data: { position: 0 },
    });
    expect(prisma.channelCategory.update).toHaveBeenCalledWith({
      where: { id: "cat-a" },
      data: { position: 1 },
    });

    await expect(
      reorderChannelCategories("owner-1", "arcadium", ["cat-a", "cat-desconhecida"])
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("canais vinculados a categorias", () => {
  it("createChannel usa a categoria informada quando pertence ao servidor", async () => {
    vi.mocked(prisma.channelCategory.findUnique).mockResolvedValue({
      id: "cat-1",
      guildId: "g-1",
    } as any);
    vi.mocked(prisma.channel.create).mockResolvedValue({
      id: "ch-1",
      guildId: "g-1",
      categoryId: "cat-1",
      name: "jogos",
    } as any);
    vi.mocked(prisma.channelMember.upsert).mockResolvedValue({} as any);

    const channel = await createChannel("owner-1", {
      guildId: "g-1",
      name: "jogos",
      type: "TEXT",
      categoryId: "cat-1",
    });

    expect(prisma.channel.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ categoryId: "cat-1" }),
    });
    expect(channel.categoryId).toBe("cat-1");
  });

  it("createChannel sem categoria usa a primeira categoria do servidor", async () => {
    vi.mocked(prisma.channelCategory.findFirst).mockResolvedValue({ id: "cat-1" } as any);
    vi.mocked(prisma.channel.create).mockResolvedValue({
      id: "ch-1",
      guildId: "g-1",
      categoryId: "cat-1",
    } as any);
    vi.mocked(prisma.channelMember.upsert).mockResolvedValue({} as any);

    await createChannel("owner-1", { guildId: "g-1", name: "geral", type: "TEXT" });
    expect(prisma.channel.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ categoryId: "cat-1" }),
    });
  });

  it("updateChannel rejeita categoria de outro servidor", async () => {
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({
      id: "ch-1",
      guildId: "g-1",
    } as any);
    vi.mocked(prisma.channelCategory.findUnique).mockResolvedValue({
      id: "cat-outra",
      guildId: "g-2",
    } as any);

    await expect(
      updateChannel("owner-1", "ch-1", { categoryId: "cat-outra" })
    ).rejects.toBeInstanceOf(ValidationError);
    expect(prisma.channel.update).not.toHaveBeenCalled();
  });
});
