import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../database/prisma", () => ({
  prisma: {
    guild: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    guildMember: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    channel: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    channelCategory: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    channelMember: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      groupBy: vi.fn(),
      upsert: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    invite: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    channelRead: { findMany: vi.fn() },
    message: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("./events", () => ({
  emitGuildEvent: vi.fn(),
  emitUserEvent: vi.fn(),
  removeUserFromGuildRoom: vi.fn(),
}));

import { prisma } from "../database/prisma";
import { emitGuildEvent } from "./events";
import { ConflictError } from "../@types/errors/conflict-error";
import { ForbiddenError } from "../@types/errors/forbidden-error";
import { NotFoundError } from "../@types/errors/not-found-error";
import { ValidationError } from "../@types/errors/validation-error";
import {
  createGuild,
  acceptInvite,
  getGuildForUser,
  getInviteInfo,
  listGuildInvites,
  updateGuild,
} from "./realtime.service";
import { guildSlugSchema, updateGuildSchema } from "./realtime.schema";
import { PERMISSIONS } from "../permissions";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.$transaction).mockImplementation(async (arg: any) =>
    typeof arg === "function" ? arg(prisma) : Promise.all(arg)
  );
  vi.mocked(prisma.guild.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.guildMember.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.channelMember.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.channel.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.channelCategory.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.channelCategory.create).mockResolvedValue({ id: "cat-1" } as any);
  vi.mocked(prisma.guildMember.upsert).mockResolvedValue({ role: "MEMBER" } as any);
  vi.mocked(prisma.channelMember.upsert).mockResolvedValue({} as any);
  vi.mocked(prisma.invite.update).mockResolvedValue({} as any);
});

describe("slug no schema", () => {
  it("aceita slug válido e rejeita formato, tamanho e reservados", () => {
    expect(guildSlugSchema.safeParse("comunidade-hermes").success).toBe(true);
    expect(guildSlugSchema.safeParse("comunidade-hermes-2").success).toBe(true);
    expect(guildSlugSchema.safeParse("a").success).toBe(false);
    expect(guildSlugSchema.safeParse("Comunidade").success).toBe(false);
    expect(guildSlugSchema.safeParse("comunidade_hermes").success).toBe(false);
    expect(guildSlugSchema.safeParse("admin").success).toBe(false);
    expect(guildSlugSchema.safeParse("a".repeat(51)).success).toBe(false);
  });

  it("updateGuildSchema aceita slug opcional junto de outros campos", () => {
    expect(updateGuildSchema.safeParse({ slug: "novo-slug" }).success).toBe(true);
    expect(updateGuildSchema.safeParse({ name: "Novo", slug: "novo-slug" }).success).toBe(true);
    expect(updateGuildSchema.safeParse({ slug: "Admin" }).success).toBe(false);
  });
});

describe("createGuild com slug", () => {
  it("gera slug normalizado automaticamente", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(null);
    (vi.mocked(prisma.guild.create) as any).mockImplementation(async (args: any) => ({
      id: "g-novo",
      ...args.data,
    }) as any);
    vi.mocked(prisma.channel.create).mockResolvedValue({ id: "ch-1" } as any);
    vi.mocked(prisma.guildMember.create).mockResolvedValue({} as any);
    vi.mocked(prisma.channelMember.create).mockResolvedValue({} as any);

    const result = await createGuild("owner-1", { name: "Comunidade Hermes" });

    expect(result.guild.slug).toBe("comunidade-hermes");
    expect(prisma.guild.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ slug: "comunidade-hermes" }),
      })
    );
  });

  it("resolve colisão com sufixo -2, -3 e assim por diante", async () => {
    const taken = new Set(["comunidade-hermes", "comunidade-hermes-2"]);
    (vi.mocked(prisma.guild.findUnique) as any).mockImplementation(async (args: any) => {
      const slug = args?.where?.slug;
      return slug && taken.has(slug) ? ({ id: `outro-${slug}` } as any) : null;
    });
    (vi.mocked(prisma.guild.create) as any).mockImplementation(async (args: any) => ({
      id: "g-novo",
      ...args.data,
    }) as any);
    vi.mocked(prisma.channel.create).mockResolvedValue({ id: "ch-1" } as any);
    vi.mocked(prisma.guildMember.create).mockResolvedValue({} as any);
    vi.mocked(prisma.channelMember.create).mockResolvedValue({} as any);

    const result = await createGuild("owner-1", { name: "Comunidade Hermes" });

    expect(result.guild.slug).toBe("comunidade-hermes-3");
  });

  it("usa fallback quando o nome não gera slug válido", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(null);
    (vi.mocked(prisma.guild.create) as any).mockImplementation(async (args: any) => ({
      id: "g-novo",
      ...args.data,
    }) as any);
    vi.mocked(prisma.channel.create).mockResolvedValue({ id: "ch-1" } as any);
    vi.mocked(prisma.guildMember.create).mockResolvedValue({} as any);
    vi.mocked(prisma.channelMember.create).mockResolvedValue({} as any);

    const result = await createGuild("owner-1", { name: "!!" });

    expect(result.guild.slug).toBe("servidor");
  });
});

describe("updateGuild com slug", () => {
  const guild = {
    id: "g-1",
    slug: "arcadium",
    name: "Arcadium",
    description: null,
    iconUrl: null,
    ownerId: "owner-1",
  };

  function mockGuildLookup(extra: Record<string, any> = {}) {
    (vi.mocked(prisma.guild.findUnique) as any).mockImplementation(async (args: any) => {
      const identifier = args?.where?.id ?? args?.where?.slug;
      if (identifier === "g-1" || identifier === "arcadium") return guild as any;
      return (extra[identifier] ?? null) as any;
    });
  }

  it("permite editar slug com validação e unicidade", async () => {
    mockGuildLookup();
    vi.mocked(prisma.guild.update).mockResolvedValue({
      ...guild,
      slug: "novo-slug",
    } as any);

    const result = await updateGuild("owner-1", "g-1", { slug: "novo-slug" });

    expect(result.slug).toBe("novo-slug");
    expect(prisma.guild.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "g-1" },
        data: expect.objectContaining({ slug: "novo-slug" }),
      })
    );
    expect(emitGuildEvent).toHaveBeenCalledWith(
      "g-1",
      "guild:updated",
      expect.objectContaining({ slug: "novo-slug", guildId: "g-1" })
    );
  });

  it("rejeita slug já usado por outro servidor com ConflictError", async () => {
    mockGuildLookup({ ocupado: { id: "g-2", slug: "ocupado" } });

    await expect(
      updateGuild("owner-1", "g-1", { slug: "ocupado" })
    ).rejects.toThrow(ConflictError);
    expect(prisma.guild.update).not.toHaveBeenCalled();
  });

  it("rejeita slug inválido ou reservado com ValidationError", async () => {
    mockGuildLookup();

    await expect(
      updateGuild("owner-1", "g-1", { slug: "Admin" })
    ).rejects.toThrow(ValidationError);
    await expect(
      updateGuild("owner-1", "g-1", { slug: "comunidade_x" })
    ).rejects.toThrow(ValidationError);
    expect(prisma.guild.update).not.toHaveBeenCalled();
  });

  it("renomear sem enviar slug mantém o slug atual", async () => {
    mockGuildLookup();
    vi.mocked(prisma.guild.update).mockResolvedValue({
      ...guild,
      name: "Arcadium 2",
    } as any);

    const result = await updateGuild("owner-1", "arcadium", { name: "Arcadium 2" });

    expect(result.slug).toBe("arcadium");
    const updateArg = vi.mocked(prisma.guild.update).mock.calls[0][0] as any;
    expect(updateArg.data).not.toHaveProperty("slug");
  });
});

describe("resolução por slug", () => {
  it("getGuildForUser resolve pelo slug e retorna DTO com slug, role e permissões", async () => {
    (vi.mocked(prisma.guild.findUnique) as any).mockImplementation(async (args: any) => {
      if (args?.where?.slug === "arcadium") {
        return {
          id: "g-1",
          slug: "arcadium",
          name: "Arcadium",
          description: "desc",
          iconUrl: null,
          ownerId: "owner-1",
          createdAt: new Date("2027-01-01T00:00:00Z"),
          updatedAt: new Date("2027-01-01T00:00:00Z"),
        } as any;
      }
      return null;
    });
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "ADMIN" } as any);

    const result = await getGuildForUser("admin-1", "arcadium");

    expect(result).toMatchObject({
      id: "g-1",
      slug: "arcadium",
      role: "ADMIN",
    });
    expect(result.permissions).toContain(PERMISSIONS.CHANNEL_CREATE);
    expect(result.permissions).not.toContain(PERMISSIONS.GUILD_DELETE);
  });

  it("getGuildForUser aceita UUID por compatibilidade", async () => {
    (vi.mocked(prisma.guild.findUnique) as any).mockImplementation(async (args: any) => {
      if (args?.where?.id === "123e4567-e89b-12d3-a456-426614174000") {
        return {
          id: "123e4567-e89b-12d3-a456-426614174000",
          slug: "arcadium",
          name: "Arcadium",
          ownerId: "owner-1",
        } as any;
      }
      return null;
    });

    const result = await getGuildForUser(
      "owner-1",
      "123e4567-e89b-12d3-a456-426614174000"
    );

    expect(result).toMatchObject({ slug: "arcadium", role: "OWNER" });
  });

  it("getGuildForUser retorna 404 para slug inexistente e 403 sem vínculo", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(null);
    await expect(getGuildForUser("user-1", "sumiu")).rejects.toThrow(NotFoundError);

    vi.mocked(prisma.guild.findUnique).mockResolvedValue({
      id: "g-1",
      slug: "arcadium",
      ownerId: "owner-1",
    } as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.channelMember.findFirst).mockResolvedValue(null);
    await expect(getGuildForUser("intruso", "arcadium")).rejects.toThrow(ForbiddenError);
  });
});

describe("slug em convites", () => {
  it("getInviteInfo inclui slug do servidor", async () => {
    vi.mocked(prisma.invite.findUnique).mockResolvedValue({
      token: "tok",
      guildId: "g-1",
      expiresAt: new Date("2027-02-01T00:00:00Z"),
      guild: {
        id: "g-1",
        slug: "arcadium",
        name: "Arcadium",
        description: null,
        iconUrl: null,
      },
    } as any);
    vi.mocked(prisma.channelMember.groupBy).mockResolvedValue([
      { userId: "u-1" },
    ] as never);

    const result = await getInviteInfo("tok");

    expect(result.slug).toBe("arcadium");
    expect(result.id).toBe("g-1");
  });

  it("acceptInvite retorna guildSlug para o redirect canônico", async () => {
    vi.mocked(prisma.invite.findUnique).mockResolvedValue({
      id: "inv-1",
      token: "tok",
      guildId: "g-1",
      expiresAt: new Date(Date.now() + 3600_000),
      maxUses: null,
      uses: 0,
      guild: { slug: "arcadium" },
    } as any);
    vi.mocked(prisma.channel.findMany).mockResolvedValue([{ id: "ch-1" }] as any);
    vi.mocked(prisma.guildMember.upsert).mockResolvedValue({ role: "MEMBER" } as any);

    const result = await acceptInvite("user-9", "tok");

    expect(result).toEqual({
      guildId: "g-1",
      guildSlug: "arcadium",
      firstChannelId: "ch-1",
    });
  });

  it("listGuildInvites inclui guildSlug e exige permissão de convite", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue({
      id: "g-1",
      slug: "arcadium",
      ownerId: "owner-1",
    } as any);
    vi.mocked(prisma.invite.findMany).mockResolvedValue([
      {
        id: "inv-1",
        token: "tok",
        guildId: "g-1",
        expiresAt: new Date("2027-02-01T00:00:00Z"),
      },
    ] as any);

    const result = await listGuildInvites("owner-1", "arcadium");

    expect(result).toEqual([
      expect.objectContaining({ id: "inv-1", guildSlug: "arcadium" }),
    ]);

    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "MEMBER" } as any);
    await expect(listGuildInvites("member-1", "g-1")).rejects.toThrow(ForbiddenError);
  });
});
