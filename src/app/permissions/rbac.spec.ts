import { describe, it, expect, vi, beforeEach } from "vitest";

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
      upsert: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    channel: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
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
    channelMember: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      upsert: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    user: { findUnique: vi.fn() },
    invite: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("../realtime/events", () => ({
  emitGuildEvent: vi.fn(),
  emitUserEvent: vi.fn(),
  removeUserFromGuildRoom: vi.fn(),
}));

import { prisma } from "../database/prisma";
import {
  emitGuildEvent,
  emitUserEvent,
  removeUserFromGuildRoom,
} from "../realtime/events";
import {
  PERMISSIONS,
  canManageRole,
  hasPermission,
  normalizeRole,
  permissionsForRole,
  resolveGuildRole,
} from "./index";
import {
  addChannelMember,
  createGuild,
  createInvite,
  deleteChannel,
  deleteGuild,
  listGuildsForUser,
  listGuildMembers,
  removeGuildMember,
  transferGuildOwnership,
  updateChannel,
  updateGuild,
  updateGuildMemberRole,
} from "../realtime/realtime.service";
import {
  addMemberSchema,
  assignableRoleSchema,
  transferOwnershipSchema,
  updateGuildSchema,
  updateMemberRoleSchema,
} from "../realtime/realtime.schema";
import { ForbiddenError } from "../@types/errors/forbidden-error";
import { NotFoundError } from "../@types/errors/not-found-error";
import { ValidationError } from "../@types/errors/validation-error";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.$transaction).mockImplementation(async (arg: any) =>
    typeof arg === "function" ? arg(prisma) : Promise.all(arg)
  );
  vi.mocked(prisma.guildMember.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.channelMember.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.channel.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.channelCategory.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.channelCategory.create).mockResolvedValue({ id: "cat-1" } as any);
  vi.mocked(prisma.channelMember.updateMany).mockResolvedValue({ count: 1 } as any);
  vi.mocked(prisma.guildMember.upsert).mockResolvedValue({} as any);
  vi.mocked(prisma.channelMember.upsert).mockResolvedValue({} as any);
  vi.mocked(prisma.guildMember.deleteMany).mockResolvedValue({ count: 1 } as any);
  vi.mocked(prisma.channelMember.deleteMany).mockResolvedValue({ count: 1 } as any);
});

/** Mocka um usuário com papel na guild. */
function mockGuildAndRole(guild: { id: string; ownerId: string }, actorId: string, role: string | null) {
  vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
  if (role === null) {
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.channelMember.findFirst).mockResolvedValue(null);
    return;
  }
  if (guild.ownerId === actorId) return;
  vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role } as any);
}

describe("RBAC — matriz de papéis e permissões", () => {
  it("OWNER tem todas as permissões, inclusive transferir e apagar", () => {
    expect(hasPermission("OWNER", PERMISSIONS.GUILD_TRANSFER_OWNERSHIP)).toBe(true);
    expect(hasPermission("OWNER", PERMISSIONS.GUILD_DELETE)).toBe(true);
    expect(permissionsForRole("OWNER")).toEqual(
      expect.arrayContaining(Object.values(PERMISSIONS))
    );
  });

  it("ADMIN gerencia canais/membros/convites, mas não transfere nem apaga a guild", () => {
    expect(hasPermission("ADMIN", PERMISSIONS.CHANNEL_CREATE)).toBe(true);
    expect(hasPermission("ADMIN", PERMISSIONS.CHANNEL_UPDATE)).toBe(true);
    expect(hasPermission("ADMIN", PERMISSIONS.CHANNEL_DELETE)).toBe(true);
    expect(hasPermission("ADMIN", PERMISSIONS.MEMBER_ROLE)).toBe(true);
    expect(hasPermission("ADMIN", PERMISSIONS.MEMBER_REMOVE)).toBe(true);
    expect(hasPermission("ADMIN", PERMISSIONS.GUILD_UPDATE)).toBe(true);
    expect(hasPermission("ADMIN", PERMISSIONS.INVITE_CREATE)).toBe(true);
    expect(hasPermission("ADMIN", PERMISSIONS.GUILD_TRANSFER_OWNERSHIP)).toBe(false);
    expect(hasPermission("ADMIN", PERMISSIONS.GUILD_DELETE)).toBe(false);
  });

  it("MODERATOR tem permissões limitadas e MEMBER nenhuma", () => {
    expect(hasPermission("MODERATOR", PERMISSIONS.CHANNEL_UPDATE)).toBe(true);
    expect(hasPermission("MODERATOR", PERMISSIONS.MEMBER_ROLE)).toBe(false);
    expect(hasPermission("MEMBER", PERMISSIONS.CHANNEL_CREATE)).toBe(false);
    expect(hasPermission("MEMBER", PERMISSIONS.GUILD_UPDATE)).toBe(false);
    expect(permissionsForRole("MEMBER")).toEqual([]);
  });

  it("normaliza papel desconhecido para MEMBER (fail-safe)", () => {
    expect(normalizeRole("admin")).toBe("ADMIN");
    expect(normalizeRole("superuser")).toBe("MEMBER");
    expect(normalizeRole(undefined)).toBe("MEMBER");
  });

  it("hierarquia: ninguém concede OWNER nem mexe no owner via papel", () => {
    expect(canManageRole("OWNER", "MEMBER", "ADMIN")).toBe(true);
    expect(canManageRole("OWNER", "ADMIN", "MEMBER")).toBe(true);
    expect(canManageRole("OWNER", "OWNER", "MEMBER")).toBe(false);
    expect(canManageRole("ADMIN", "MEMBER", "ADMIN")).toBe(true);
    expect(canManageRole("ADMIN", "MEMBER", "OWNER")).toBe(false);
    expect(canManageRole("ADMIN", "ADMIN", "MEMBER")).toBe(false);
    expect(canManageRole("ADMIN", "MEMBER", "ADMIN")).toBe(true);
    expect(canManageRole("MODERATOR", "MEMBER", "MODERATOR")).toBe(true);
    expect(canManageRole("MODERATOR", "MEMBER", "ADMIN")).toBe(false);
    expect(canManageRole("MEMBER", "MEMBER", "MEMBER")).toBe(false);
  });

  it("resolveGuildRole usa ownerId > GuildMember > fallback legado", async () => {
    const guild = { id: "g-1", ownerId: "owner-1" };
    expect(await resolveGuildRole(guild, "owner-1")).toBe("OWNER");

    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "ADMIN" } as any);
    expect(await resolveGuildRole(guild, "user-2")).toBe("ADMIN");

    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.channelMember.findFirst).mockResolvedValue({ role: "OWNER" } as any);
    expect(await resolveGuildRole(guild, "legacy-1")).toBe("ADMIN");

    vi.mocked(prisma.channelMember.findFirst).mockResolvedValue(null);
    expect(await resolveGuildRole(guild, "outsider")).toBeNull();
  });
});

describe("schemas RBAC", () => {
  it("addMemberSchema aceita apenas ADMIN/MODERATOR/MEMBER (default MEMBER)", () => {
    expect(addMemberSchema.parse({ userId: "u-1" })).toEqual({
      userId: "u-1",
      role: "MEMBER",
    });
    expect(addMemberSchema.parse({ userId: "u-1", role: "ADMIN" }).role).toBe("ADMIN");
    expect(addMemberSchema.safeParse({ userId: "u-1", role: "OWNER" }).success).toBe(false);
    expect(addMemberSchema.safeParse({ userId: "u-1", role: "GOD" }).success).toBe(false);
    expect(assignableRoleSchema.safeParse("MODERATOR").success).toBe(true);
  });

  it("updateMemberRoleSchema e transferOwnershipSchema validam entrada", () => {
    expect(updateMemberRoleSchema.safeParse({ role: "ADMIN" }).success).toBe(true);
    expect(updateMemberRoleSchema.safeParse({ role: "OWNER" }).success).toBe(false);
    expect(updateMemberRoleSchema.safeParse({}).success).toBe(false);

    expect(transferOwnershipSchema.safeParse({ userId: "u-2" }).success).toBe(true);
    expect(transferOwnershipSchema.safeParse({}).success).toBe(false);
  });

  it("updateGuildSchema exige ao menos um campo", () => {
    expect(updateGuildSchema.safeParse({}).success).toBe(false);
    expect(updateGuildSchema.safeParse({ name: "Novo" }).success).toBe(true);
    expect(updateGuildSchema.safeParse({ description: "nova desc" }).success).toBe(true);
  });
});

describe("transferGuildOwnership", () => {
  const guild = { id: "g-1", ownerId: "owner-1" };

  function mockSuccessfulTransfer() {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: "user-2" } as any);
    (vi.mocked(prisma.guildMember.findUnique) as any).mockImplementation(
      async (args: any) => {
        const userId = args?.where?.guildId_userId?.userId;
        if (userId === "user-2") return { role: "MEMBER" };
        return null;
      }
    );
    vi.mocked(prisma.channel.findMany).mockResolvedValue([
      { id: "ch-1" },
      { id: "ch-2" },
    ] as any);
    vi.mocked(prisma.guild.update).mockResolvedValue({ ...guild, ownerId: "user-2" } as any);
  }

  it("owner transfere para membro: novo OWNER, antigo vira ADMIN e ganha acesso aos canais", async () => {
    mockSuccessfulTransfer();

    const res = await transferGuildOwnership("owner-1", "g-1", { userId: "user-2" });

    expect(res).toEqual({
      guildId: "g-1",
      previousOwnerId: "owner-1",
      newOwnerId: "user-2",
      previousOwnerRole: "ADMIN",
      newOwnerRole: "OWNER",
    });
    expect(prisma.guild.update).toHaveBeenCalledWith({
      where: { id: "g-1" },
      data: { ownerId: "user-2" },
    });
    expect(prisma.guildMember.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { guildId_userId: { guildId: "g-1", userId: "owner-1" } },
        update: { role: "ADMIN" },
      })
    );
    expect(prisma.guildMember.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { guildId_userId: { guildId: "g-1", userId: "user-2" } },
        update: { role: "OWNER" },
      })
    );
    expect(prisma.channelMember.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.channelMember.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { channelId_userId: { channelId: "ch-1", userId: "user-2" } },
        create: { channelId: "ch-1", userId: "user-2", role: "OWNER" },
        update: { role: "OWNER" },
      })
    );
    expect(emitGuildEvent).toHaveBeenCalledWith("g-1", "guild:owner-transferred", res);
  });

  it("não-owner recebe 403 e nada é alterado", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "ADMIN" } as any);

    await expect(
      transferGuildOwnership("admin-1", "g-1", { userId: "user-2" })
    ).rejects.toThrow(ForbiddenError);
    expect(prisma.guild.update).not.toHaveBeenCalled();
    expect(emitGuildEvent).not.toHaveBeenCalled();
  });

  it("transferir para si mesmo retorna 400", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    await expect(
      transferGuildOwnership("owner-1", "g-1", { userId: "owner-1" })
    ).rejects.toThrow(ValidationError);
    expect(prisma.guild.update).not.toHaveBeenCalled();
  });

  it("alvo inexistente retorna 404", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    await expect(
      transferGuildOwnership("owner-1", "g-1", { userId: "ghost" })
    ).rejects.toThrow(NotFoundError);
    expect(prisma.guild.update).not.toHaveBeenCalled();
  });

  it("alvo que não é membro do servidor retorna 400", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: "outsider" } as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.channelMember.findFirst).mockResolvedValue(null);

    await expect(
      transferGuildOwnership("owner-1", "g-1", { userId: "outsider" })
    ).rejects.toThrow(ValidationError);
    expect(prisma.guild.update).not.toHaveBeenCalled();
  });

  it("guild inexistente retorna 404", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(null);
    await expect(
      transferGuildOwnership("owner-1", "missing", { userId: "user-2" })
    ).rejects.toThrow(NotFoundError);
  });

  it("atomicidade: erro no meio da transação propaga e não emite evento", async () => {
    mockSuccessfulTransfer();
    vi.mocked(prisma.channelMember.upsert).mockRejectedValueOnce(new Error("db down"));

    await expect(
      transferGuildOwnership("owner-1", "g-1", { userId: "user-2" })
    ).rejects.toThrow("db down");
    expect(emitGuildEvent).not.toHaveBeenCalled();
  });
});

describe("updateGuildMemberRole", () => {
  const guild = { id: "g-1", ownerId: "owner-1" };

  it("owner promove MEMBER a ADMIN e sincroniza ChannelMember", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "MEMBER" } as any);
    vi.mocked(prisma.guildMember.upsert).mockResolvedValue({} as any);

    const res = await updateGuildMemberRole("owner-1", "g-1", "user-2", {
      role: "ADMIN",
    });

    expect(res).toEqual({
      guildId: "g-1",
      userId: "user-2",
      role: "ADMIN",
      previousRole: "MEMBER",
    });
    expect(prisma.guildMember.upsert).toHaveBeenCalledWith({
      where: { guildId_userId: { guildId: "g-1", userId: "user-2" } },
      create: { guildId: "g-1", userId: "user-2", role: "ADMIN" },
      update: { role: "ADMIN" },
    });
    expect(prisma.channelMember.updateMany).toHaveBeenCalledWith({
      where: { userId: "user-2", channel: { guildId: "g-1" } },
      data: { role: "ADMIN" },
    });
    expect(emitGuildEvent).toHaveBeenCalledWith("g-1", "guild:member-updated", {
      guildId: "g-1",
      userId: "user-2",
      role: "ADMIN",
    });
  });

  it("ADMIN pode promover MEMBER, mas não alterar outro ADMIN", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    // Ator admin-1 com papel ADMIN
    vi.mocked(prisma.guildMember.findUnique)
      .mockResolvedValueOnce({ role: "ADMIN" } as any)
      .mockResolvedValueOnce({ role: "MEMBER" } as any);
    await expect(
      updateGuildMemberRole("admin-1", "g-1", "user-2", { role: "ADMIN" })
    ).resolves.toMatchObject({ role: "ADMIN" });

    vi.mocked(prisma.guildMember.findUnique).mockReset();
    vi.mocked(prisma.guildMember.findUnique)
      .mockResolvedValueOnce({ role: "ADMIN" } as any)
      .mockResolvedValueOnce({ role: "ADMIN" } as any);
    await expect(
      updateGuildMemberRole("admin-1", "g-1", "admin-2", { role: "MEMBER" })
    ).rejects.toThrow(ForbiddenError);
  });

  it("MEMBER não tem permissão (403)", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "MEMBER" } as any);
    await expect(
      updateGuildMemberRole("user-2", "g-1", "user-3", { role: "ADMIN" })
    ).rejects.toThrow(ForbiddenError);
    expect(prisma.guildMember.upsert).not.toHaveBeenCalled();
  });

  it("não é possível alterar o próprio papel nem o papel do owner", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    await expect(
      updateGuildMemberRole("owner-1", "g-1", "owner-1", { role: "ADMIN" })
    ).rejects.toThrow(ForbiddenError);

    // ADMIN tentando rebaixar o OWNER (alvo é o ownerId da guild)
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({
      role: "ADMIN",
    } as any);
    await expect(
      updateGuildMemberRole("admin-1", "g-1", "owner-1", { role: "MEMBER" })
    ).rejects.toThrow(ForbiddenError);
    expect(prisma.guildMember.upsert).not.toHaveBeenCalled();
  });

  it("alvo fora da guild retorna 404", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.channelMember.findFirst).mockResolvedValue(null);
    await expect(
      updateGuildMemberRole("owner-1", "g-1", "ghost", { role: "ADMIN" })
    ).rejects.toThrow(NotFoundError);
  });
});

describe("removeGuildMember", () => {
  const guild = { id: "g-1", ownerId: "owner-1" };

  it("owner remove ADMIN: apaga vínculos e avisa guild/usuário", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "ADMIN" } as any);

    const res = await removeGuildMember("owner-1", "g-1", "admin-1");

    expect(res).toEqual({ guildId: "g-1", userId: "admin-1", role: "ADMIN" });
    expect(prisma.guildMember.deleteMany).toHaveBeenCalledWith({
      where: { guildId: "g-1", userId: "admin-1" },
    });
    expect(prisma.channelMember.deleteMany).toHaveBeenCalledWith({
      where: { userId: "admin-1", channel: { guildId: "g-1" } },
    });
    expect(emitGuildEvent).toHaveBeenCalledWith("g-1", "guild:member-removed", {
      guildId: "g-1",
      userId: "admin-1",
    });
    expect(emitUserEvent).toHaveBeenCalledWith("admin-1", "guild:member-removed", {
      guildId: "g-1",
      userId: "admin-1",
    });
    expect(removeUserFromGuildRoom).toHaveBeenCalledWith("admin-1", "g-1");
  });

  it("owner não pode se remover sem transferir antes", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    await expect(
      removeGuildMember("owner-1", "g-1", "owner-1")
    ).rejects.toThrow(ForbiddenError);
    expect(prisma.guildMember.deleteMany).not.toHaveBeenCalled();
  });

  it("ADMIN não pode remover owner nem outro ADMIN", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "ADMIN" } as any);

    await expect(
      removeGuildMember("admin-1", "g-1", "owner-1")
    ).rejects.toThrow(ForbiddenError);
    await expect(
      removeGuildMember("admin-1", "g-1", "admin-2")
    ).rejects.toThrow(ForbiddenError);
    expect(prisma.guildMember.deleteMany).not.toHaveBeenCalled();
  });

  it("MEMBER não pode remover ninguém (403)", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "MEMBER" } as any);
    await expect(
      removeGuildMember("user-2", "g-1", "user-3")
    ).rejects.toThrow(ForbiddenError);
  });
});

describe("RBAC em guild/channel/invite", () => {
  const guild = { id: "g-1", ownerId: "owner-1" };

  it("updateGuild: ADMIN edita; MEMBER recebe 403", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "ADMIN" } as any);
    vi.mocked(prisma.guild.update).mockResolvedValue({ id: "g-1", name: "Novo" } as any);

    await expect(
      updateGuild("admin-1", "g-1", { name: "Novo" })
    ).resolves.toMatchObject({ name: "Novo" });

    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "MEMBER" } as any);
    await expect(
      updateGuild("user-2", "g-1", { name: "Novo" })
    ).rejects.toThrow(ForbiddenError);
  });

  it("deleteGuild: só OWNER; ADMIN recebe 403", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "ADMIN" } as any);

    await expect(deleteGuild("admin-1", "g-1")).rejects.toThrow(ForbiddenError);
    expect(prisma.guild.delete).not.toHaveBeenCalled();

    await expect(deleteGuild("owner-1", "g-1")).resolves.toEqual({ id: "g-1" });
    expect(prisma.guild.delete).toHaveBeenCalledWith({ where: { id: "g-1" } });
  });

  it("updateChannel/deleteChannel: ADMIN gerencia canais; MEMBER 403", async () => {
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({
      id: "ch-1",
      guildId: "g-1",
    } as any);
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "ADMIN" } as any);
    vi.mocked(prisma.channel.update).mockResolvedValue({ id: "ch-1", name: "geral-2" } as any);
    vi.mocked(prisma.channel.delete).mockResolvedValue({ id: "ch-1" } as any);

    await expect(
      updateChannel("admin-1", "ch-1", { name: "geral-2" })
    ).resolves.toMatchObject({ name: "geral-2" });
    await expect(deleteChannel("admin-1", "ch-1")).resolves.toEqual({
      id: "ch-1",
      guildId: "g-1",
    });

    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "MEMBER" } as any);
    await expect(
      updateChannel("user-2", "ch-1", { name: "x2" })
    ).rejects.toThrow(ForbiddenError);
    await expect(deleteChannel("user-2", "ch-1")).rejects.toThrow(ForbiddenError);
  });

  it("createInvite: ADMIN e MODERATOR podem; MEMBER não", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    (vi.mocked(prisma.invite.create) as any).mockImplementation(
      async (args: any) => ({
        id: "inv-1",
        ...args.data,
      })
    );

    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "ADMIN" } as any);
    await expect(createInvite("admin-1", "g-1", {})).resolves.toMatchObject({
      guildId: "g-1",
      createdById: "admin-1",
    });

    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "MODERATOR" } as any);
    await expect(createInvite("mod-1", "g-1", {})).resolves.toMatchObject({
      createdById: "mod-1",
    });

    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "MEMBER" } as any);
    await expect(createInvite("user-2", "g-1", {})).rejects.toThrow(ForbiddenError);
  });

  it("addChannelMember: cria GuildMember com papel desejado e respeita hierarquia", async () => {
    vi.mocked(prisma.channel.findUnique).mockResolvedValue({
      id: "ch-1",
      guildId: "g-1",
    } as any);
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(guild as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: "user-9" } as any);
    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue(null);

    await addChannelMember("owner-1", "ch-1", { userId: "user-9", role: "ADMIN" });
    expect(prisma.guildMember.create).toHaveBeenCalledWith({
      data: { guildId: "g-1", userId: "user-9", role: "ADMIN" },
    });

    vi.mocked(prisma.guildMember.findUnique).mockResolvedValue({ role: "MEMBER" } as any);
    await expect(
      addChannelMember("user-2", "ch-1", { userId: "user-9", role: "ADMIN" })
    ).rejects.toThrow(ForbiddenError);
  });
});

describe("listGuildsForUser com papel/permissões", () => {
  it("retorna role + permissions do solicitante por guild", async () => {
    vi.mocked(prisma.guild.findMany).mockResolvedValue([
      { id: "g-1", name: "A", ownerId: "user-1", channels: [] },
      { id: "g-2", name: "B", ownerId: "owner-9", channels: [] },
      { id: "g-3", name: "C", ownerId: "owner-8", channels: [] },
    ] as any);
    vi.mocked(prisma.guildMember.findMany).mockResolvedValue([
      { guildId: "g-2", role: "ADMIN" },
    ] as any);

    const res = await listGuildsForUser("user-1");
    const byId = new Map(res.map((g: any) => [g.id, g]));

    expect(byId.get("g-1")).toMatchObject({ role: "OWNER" });
    expect(byId.get("g-1").permissions).toEqual(
      expect.arrayContaining([PERMISSIONS.GUILD_TRANSFER_OWNERSHIP])
    );
    expect(byId.get("g-2")).toMatchObject({ role: "ADMIN" });
    expect(byId.get("g-2").permissions).not.toContain(PERMISSIONS.GUILD_DELETE);
    expect(byId.get("g-3")).toMatchObject({ role: "MEMBER" });
    expect(byId.get("g-3").permissions).toEqual([]);
  });
});

describe("listGuildMembers", () => {
  it("ordena por papel e garante o owner mesmo sem linha em GuildMember", async () => {
    vi.mocked(prisma.guild.findUnique).mockResolvedValue({
      id: "g-1",
      ownerId: "owner-1",
    } as any);
    vi.mocked(prisma.guildMember.findMany).mockResolvedValue([
      {
        userId: "user-2",
        role: "MEMBER",
        user: { displayName: "Membro", username: "membro", nameColor: null, status: "ONLINE", lastSeenAt: null },
      },
      {
        userId: "admin-1",
        role: "ADMIN",
        user: { displayName: "Admin", username: "admin", nameColor: null, status: "ONLINE", lastSeenAt: null },
      },
    ] as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      displayName: "Dono",
      username: "dono",
      nameColor: null,
      status: "ONLINE",
      lastSeenAt: null,
    } as any);

    const res = await listGuildMembers("g-1", "owner-1");
    expect(res.members.map((m) => [m.userId, m.role])).toEqual([
      ["owner-1", "OWNER"],
      ["admin-1", "ADMIN"],
      ["user-2", "MEMBER"],
    ]);
  });
});

describe("createGuild", () => {
  it("cria GuildMember OWNER e ChannelMember OWNER na mesma transação", async () => {
    vi.mocked(prisma.guild.findUnique).mockReset();
    vi.mocked(prisma.guild.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.guild.create).mockResolvedValue({ id: "g-1", ownerId: "owner-1", slug: "novo" } as any);
    vi.mocked(prisma.channel.create).mockResolvedValue({ id: "ch-1" } as any);
    vi.mocked(prisma.guildMember.create).mockResolvedValue({} as any);
    vi.mocked(prisma.channelMember.create).mockResolvedValue({} as any);

    await createGuild("owner-1", { name: "Novo" });

    expect(prisma.guild.create).toHaveBeenCalledWith({
      data: {
        name: "Novo",
        slug: "novo",
        description: undefined,
        iconUrl: null,
        ownerId: "owner-1",
      },
    });
    expect(prisma.guildMember.create).toHaveBeenCalledWith({
      data: { guildId: "g-1", userId: "owner-1", role: "OWNER" },
    });
    expect(prisma.channelMember.create).toHaveBeenCalledWith({
      data: { channelId: "ch-1", userId: "owner-1", role: "OWNER" },
    });
  });
});
