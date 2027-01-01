import { prisma } from "../../../database/prisma";
import { NotFoundError } from "../../../@types/errors/not-found-error";
import { presence } from "../../../realtime/presence.service";
import {
  getCallStartedAt,
  listCallParticipants,
  updateCallParticipantProfile,
} from "../../../realtime/call.service";
import { emitToGuild } from "../../../realtime/socket";
import { UpdateProfileInput } from "./update-profile.schema";

export async function updateProfileUseCase(userId: string, input: UpdateProfileInput) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new NotFoundError("Usuário não encontrado");
  }

  const updated = await prisma.user.update({
    where: { id: userId },
    data: {
      ...(input.displayName !== undefined && { displayName: input.displayName }),
      ...(input.bio !== undefined && { bio: input.bio }),
      ...(input.avatarUrl !== undefined && { avatarUrl: input.avatarUrl }),
      ...(input.nameColor !== undefined && { nameColor: input.nameColor }),
      ...(input.status !== undefined && { status: input.status }),
    },
    select: {
      id: true,
      email: true,
      username: true,
      displayName: true,
      avatarUrl: true,
      nameColor: true,
      bio: true,
      status: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  if (input.status !== undefined) {
    await presence.applyStatus(userId, updated.status);
  }

  if (
    input.displayName !== undefined ||
    input.avatarUrl !== undefined ||
    input.nameColor !== undefined
  ) {
    const affectedRooms = updateCallParticipantProfile(userId, {
      ...(input.displayName !== undefined
        ? { displayName: updated.displayName || updated.username }
        : {}),
      ...(input.avatarUrl !== undefined ? { avatarUrl: updated.avatarUrl } : {}),
      ...(input.nameColor !== undefined ? { color: updated.nameColor } : {}),
    });
    for (const target of affectedRooms) {
      emitToGuild(target.guildId, "call:participants", {
        guildId: target.guildId,
        channelId: target.channelId,
        participants: listCallParticipants(target.room),
        startedAt: getCallStartedAt(target.room),
      });
    }
  }

  return updated;
}
