import { createServer, type Server as HttpServer } from "node:http";
import type { Express } from "express";
import { Server, type Socket } from "socket.io";
import jwt from "jsonwebtoken";
import { createAdapter } from "@socket.io/redis-adapter";
import { createClient } from "redis";
import { env } from "../config";
import { prisma } from "../database/prisma";
import { logger } from "../../shared/logger";
import { setRealtimeIO } from "./events";
import { UnauthorizedError } from "../@types/errors/unauthorized-error";
import {
  sendMessageSchema,
  joinChannelSchema,
  callJoinSchema,
  callSignalSchema,
  callLeaveSchema,
  callChatSendSchema,
  presenceSetSchema,
} from "./realtime.schema";
import {
  assertChannelMembership,
  notifyChannelUnread,
  sendChannelMessage,
  toMessageDTO,
} from "./realtime.service";
import { presence } from "./presence.service";
import { notifyChannelMessage } from "../services/notifications/notification.service";
import {
  createCallRoom,
  getCallStartedAt,
  storeLastSignal,
  clearCallSignals,
  joinCallParticipant,
  removeCallParticipant,
  listCallParticipants,
  listCallChatMessages,
  appendCallChatMessage,
  findCallParticipantByUser,
  type CallSignal,
} from "./call.service";

interface JwtPayload {
  sub: string;
  sessionId: string;
}

export interface VerifiedSocketAuth {
  userId: string;
  sessionId: string;
}

export function roomForChannel(channelId: string): string {
  return `channel:${channelId}`;
}

export function roomForGuild(guildId: string): string {
  return `guild:${guildId}`;
}

export function roomForUser(userId: string): string {
  return `user:${userId}`;
}

function extractBearerToken(raw?: string | null): string {
  if (!raw) throw new UnauthorizedError("Token não informado");
  const token = raw.startsWith("Bearer ") ? raw.slice(7) : raw;
  if (!token) throw new UnauthorizedError("Token não informado");
  return token;
}

/** Mesma regra do auth-middleware REST: JWT válido + sessão existente/não expirada + binding token/sub. */
export async function verifySocketToken(
  rawToken?: string | null
): Promise<VerifiedSocketAuth> {
  const token = extractBearerToken(rawToken);
  let decoded: JwtPayload;
  try {
    decoded = jwt.verify(token, env.JWT_SECRET) as JwtPayload;
  } catch {
    throw new UnauthorizedError("Token inválido ou expirado");
  }

  const session = await prisma.session.findUnique({
    where: { id: decoded.sessionId },
  });
  if (!session || session.expiresAt < new Date()) {
    if (session) {
      await prisma.session.delete({ where: { id: session.id } });
    }
    throw new UnauthorizedError("Sessão expirada ou inválida");
  }
  if (session.token !== token) {
    throw new UnauthorizedError("Sessão expirada ou inválida");
  }
  if (session.userId !== decoded.sub) {
    throw new UnauthorizedError("Sessão expirada ou inválida");
  }
  return { userId: decoded.sub, sessionId: decoded.sessionId };
}

type Ack = (res: unknown) => void;

async function guildIdsForUser(userId: string): Promise<string[]> {
  const guilds = await prisma.guild.findMany({
    where: {
      OR: [
        { ownerId: userId },
        { members: { some: { userId } } },
        { channels: { some: { members: { some: { userId } } } } },
      ],
    },
    select: { id: true },
  });
  return guilds.map((guild) => guild.id);
}

async function attachPresence(socket: Socket): Promise<void> {
  const authUser = socket.data.user as { id: string } | undefined;
  const userId = authUser?.id;
  if (!userId) return;

  socket.on("disconnect", () => {
    void presence.disconnect(userId, socket.id);
  });

  socket.on("presence:set", async (payload: unknown, ack?: Ack) => {
    try {
      const parsed = presenceSetSchema.safeParse(payload);
      if (!parsed.success) {
        return ack?.({
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Payload inválido",
        });
      }
      const snapshot = await presence.setStatus(userId, parsed.data.status);
      return ack?.({ ok: true, ...snapshot });
    } catch (err: any) {
      return ack?.({
        ok: false,
        error: err?.message ?? "Falha ao atualizar presença",
      });
    }
  });

  try {
    await socket.join(roomForUser(userId));
    const guildIds = await guildIdsForUser(userId);
    await Promise.all(
      guildIds.map((guildId) => socket.join(roomForGuild(guildId)))
    );
    await presence.connect(userId, socket.id, guildIds);
  } catch (err) {
    logger.error({ err, userId }, "Falha ao inicializar presença do socket");
  }
}

export function registerSocketHandlers(io: Server, socket: Socket): void {
  const authUser = socket.data.user as { id: string } | undefined;
  const userId = authUser?.id;
  if (!userId) {
    socket.disconnect(true);
    return;
  }

  socket.on("channel:join", async (payload: unknown, ack?: Ack) => {
    try {
      const parsed = joinChannelSchema.safeParse(payload);
      if (!parsed.success) {
        return ack?.({
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Payload inválido",
        });
      }
      await assertChannelMembership(parsed.data.channelId, userId);
      await socket.join(roomForChannel(parsed.data.channelId));
      return ack?.({ ok: true, channelId: parsed.data.channelId });
    } catch (err: any) {
      return ack?.({
        ok: false,
        error: err?.message ?? "Falha ao entrar no canal",
      });
    }
  });

  socket.on("channel:leave", async (payload: unknown, ack?: Ack) => {
    try {
      const parsed = joinChannelSchema.safeParse(payload);
      if (!parsed.success) {
        return ack?.({
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Payload inválido",
        });
      }
      await socket.leave(roomForChannel(parsed.data.channelId));
      return ack?.({ ok: true, channelId: parsed.data.channelId });
    } catch (err: any) {
      return ack?.({
        ok: false,
        error: err?.message ?? "Falha ao sair do canal",
      });
    }
  });

  socket.on("message:send", async (payload: unknown, ack?: Ack) => {
    // clientMessageId em TODOS os acks: o frontend casa a confirmação
    // com a mensagem pendente (otimista) por esse id.
    const requestedClientId =
      typeof (payload as { clientMessageId?: unknown } | null)?.clientMessageId ===
      "string"
        ? (payload as { clientMessageId: string }).clientMessageId
        : null;
    try {
      const parsed = sendMessageSchema.safeParse(payload);
      if (!parsed.success) {
        return ack?.({
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Mensagem inválida",
          clientMessageId: requestedClientId,
        });
      }
      const { message, deduplicated } = await sendChannelMessage({
        channelId: parsed.data.channelId,
        authorId: userId,
        content: parsed.data.content,
        clientMessageId: parsed.data.clientMessageId,
        audio: parsed.data.audio,
        attachments: parsed.data.attachments,
        replyToId: parsed.data.replyToId,
      });
      if (!deduplicated) {
        io.to(roomForChannel(parsed.data.channelId)).emit("message:new", message);
        void notifyChannelUnread(parsed.data.channelId).catch((err) =>
          logger.warn({ err, channelId: parsed.data.channelId }, "Falha ao atualizar contadores de unread")
        );
        void notifyChannelMessage(io, message).catch((err) =>
          logger.warn(
            { err, messageId: message.id },
            "Falha ao disparar notificações da mensagem"
          )
        );
      }
      return ack?.({
        ok: true,
        message,
        deduplicated,
        clientMessageId: message.clientMessageId,
      });
    } catch (err: any) {
      return ack?.({
        ok: false,
        error: err?.message ?? "Falha ao enviar mensagem",
        clientMessageId: requestedClientId,
      });
    }
  });

  // Relay de "digitando": sem persistência, só repassa aos outros membros
  // da room. Exige membership para não vazar presença a estranhos.
  socket.on("typing", async (payload: unknown, ack?: Ack) => {
    try {
      const parsed = joinChannelSchema.safeParse(payload);
      if (!parsed.success) {
        return ack?.({
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Payload inválido",
        });
      }
      await assertChannelMembership(parsed.data.channelId, userId);
      socket
        .to(roomForChannel(parsed.data.channelId))
        .emit("typing", { channelId: parsed.data.channelId, user: userId });
      return ack?.({ ok: true });
    } catch (err: any) {
      return ack?.({
        ok: false,
        error: err?.message ?? "Falha ao enviar typing",
      });
    }
  });

  // ---- WebRTC signaling (chamadas) ----

  function broadcastCallParticipants(
    room: string,
    guildId: string,
    channelId: string
  ): void {
    io.to(roomForGuild(guildId))
      .to(room)
      .emit("call:participants", {
        guildId,
        channelId,
        participants: listCallParticipants(room),
        startedAt: getCallStartedAt(room),
      });
  }

  // Remove a presença na call quando o socket cai sem chamar call:leave.
  socket.on("disconnect", () => {
    const room = socket.data.callRoom as string | undefined;
    if (!room) return;
    const removed = removeCallParticipant(room, socket.id);
    clearCallSignals(userId);
    delete socket.data.callRoom;
    if (removed) {
      broadcastCallParticipants(room, removed.guildId, removed.channelId);
    }
  });

  // Entra na room call:{guildId}:{channelId} após validar guild/canal/membership.
  // Usuário vem SEMPRE de socket.data.user.id (JWT verificado no handshake);
  // o userId do payload só precisa conferir com o autenticado.
  socket.on("call:join", async (payload: unknown, ack?: Ack) => {
    try {
      const parsed = callJoinSchema.safeParse(payload);
      if (!parsed.success) {
        return ack?.({
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Payload inválido",
        });
      }
      const { guildId, channelId, userId: requestedUserId } = parsed.data;
      if (requestedUserId !== userId) {
        return ack?.({
          ok: false,
          error: "userId não confere com o usuário autenticado",
        });
      }
      const identity = await createCallRoom({
        guildId,
        channelId,
        userId,
        socket,
      });
      const profile = await prisma.user.findUnique({
        where: { id: userId },
        select: { displayName: true, username: true, avatarUrl: true, nameColor: true },
      });
      joinCallParticipant({
        room: identity.room,
        guildId,
        channelId,
        userId,
        socketId: socket.id,
        displayName: profile?.displayName || profile?.username || userId,
        username: profile?.username || "",
        avatarUrl: profile?.avatarUrl ?? null,
        color: profile?.nameColor ?? null,
      });
      // Guarda a room atual: call:signal usa esse contexto p/ relay.
      socket.data.callRoom = identity.room;
      broadcastCallParticipants(identity.room, guildId, channelId);
      return ack?.({
        ok: true,
        room: identity.room,
        guildId,
        channelId,
        startedAt: getCallStartedAt(identity.room),
        participants: listCallParticipants(identity.room),
        chat: listCallChatMessages(identity.room),
      });
    } catch (err: any) {
      return ack?.({
        ok: false,
        error: err?.message ?? "Falha ao entrar na call",
      });
    }
  });

  // Relay SDP/ICE entre peers da room; guarda o último sinal por par (from->to).
  socket.on("call:signal", async (payload: unknown, ack?: Ack) => {
    try {
      const parsed = callSignalSchema.safeParse(payload);
      if (!parsed.success) {
        return ack?.({
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Payload inválido",
        });
      }
      const { from, to, type, data } = parsed.data;
      if (from !== userId) {
        return ack?.({
          ok: false,
          error: "Sinal deve ser enviado pelo usuário autenticado",
        });
      }
      const room = socket.data.callRoom as string | undefined;
      if (!room) {
        return ack?.({
          ok: false,
          error: "Nenhuma call ativa neste canal",
        });
      }
      if (to !== "*" && !findCallParticipantByUser(room, to)) {
        logger.warn(
          { room, from, to, type },
          "call:signal para destinatário que não está no roster da call",
        );
      }
      const signal: CallSignal = { from, to, type, data };
      storeLastSignal(signal);
      // Entrega aos outros peers da room (exceto o remetente).
      socket.to(room).emit("call:signal", signal);
      return ack?.({ ok: true, from, to, type });
    } catch (err: any) {
      return ack?.({
        ok: false,
        error: err?.message ?? "Falha ao enviar sinal",
      });
    }
  });

  socket.on("call:leave", async (payload: unknown, ack?: Ack) => {
    try {
      const parsed = callLeaveSchema.safeParse(payload);
      if (!parsed.success) {
        return ack?.({
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Payload inválido",
        });
      }
      const { room } = parsed.data;
      clearCallSignals(userId);
      await socket.leave(room);
      if (socket.data.callRoom === room) {
        delete socket.data.callRoom;
      }
      const removed = removeCallParticipant(room, socket.id);
      if (removed) {
        broadcastCallParticipants(room, removed.guildId, removed.channelId);
      }
      return ack?.({ ok: true, room });
    } catch (err: any) {
      return ack?.({
        ok: false,
        error: err?.message ?? "Falha ao sair da call",
      });
    }
  });

  // Chat exclusivo da chamada: só quem está na room ativa envia e recebe.
  socket.on("call:chat:send", async (payload: unknown, ack?: Ack) => {
    const requestedClientId =
      typeof (payload as { clientMessageId?: unknown } | null)
        ?.clientMessageId === "string"
        ? (payload as { clientMessageId: string }).clientMessageId
        : null;
    try {
      const parsed = callChatSendSchema.safeParse(payload);
      if (!parsed.success) {
        return ack?.({
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Mensagem inválida",
          clientMessageId: requestedClientId,
        });
      }
      const room = socket.data.callRoom as string | undefined;
      if (!room) {
        return ack?.({
          ok: false,
          error: "Nenhuma call ativa neste canal",
          clientMessageId: parsed.data.clientMessageId,
        });
      }
      const participant = findCallParticipantByUser(room, userId);
      if (!participant) {
        return ack?.({
          ok: false,
          error: "Você não está nesta chamada",
          clientMessageId: parsed.data.clientMessageId,
        });
      }
      const { message, deduplicated } = appendCallChatMessage(room, {
        clientMessageId: parsed.data.clientMessageId,
        userId,
        displayName: participant.displayName,
        username: participant.username,
        avatarUrl: participant.avatarUrl,
        color: participant.color,
        content: parsed.data.content,
        audio: parsed.data.audio,
        attachments: parsed.data.attachments,
      });
      if (!deduplicated) {
        io.to(room).emit("call:chat:message", message);
      }
      return ack?.({
        ok: true,
        message,
        deduplicated,
        clientMessageId: message.clientMessageId,
      });
    } catch (err: any) {
      return ack?.({
        ok: false,
        error: err?.message ?? "Falha ao enviar mensagem",
        clientMessageId: requestedClientId,
      });
    }
  });
}

async function setupRedisAdapter(io: Server): Promise<void> {
  if (!env.REDIS_URL) {
    logger.info("REDIS_URL ausente: Socket.IO em modo single-instance");
    return;
  }
  const pubClient = createClient({ url: env.REDIS_URL });
  const subClient = pubClient.duplicate();
  await Promise.all([pubClient.connect(), subClient.connect()]);
  io.adapter(createAdapter(pubClient, subClient));
  logger.info("Socket.IO com Redis adapter (multi-instância)");
}

let activeIO: Server | null = null;

export function emitToGuild(guildId: string, event: string, payload: unknown): void {
  activeIO?.to(`guild:${guildId}`).emit(event, payload);
}

const NATIVE_APP_ORIGINS = [
  "https://localhost",
  "http://localhost",
  "capacitor://localhost",
  "app://hermes",
] as const;

/**
 * Monta a lista deduplicada de origens CORS aceitas pelo Socket.IO,
 * combinando o frontend web (`FRONTEND_URL`), as origens padrão de apps
 * Electron/Capacitor e eventuais origens extras em `CORS_ORIGINS`.
 */
export function getAllowedSocketOrigins(
  frontendUrl = env.FRONTEND_URL,
  extraOrigins = env.CORS_ORIGINS,
): string[] {
  const extras = (extraOrigins ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  return Array.from(new Set([frontendUrl, ...NATIVE_APP_ORIGINS, ...extras]));
}

export function createRealtimeServer(app: Express): {
  httpServer: HttpServer;
  io: Server;
} {
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: getAllowedSocketOrigins(), credentials: true },
    transports: ["websocket"],
  });
  activeIO = io;

  setRealtimeIO(io);

  io.use(async (socket, next) => {
    try {
      const raw =
        (socket.handshake.auth?.token as string | undefined) ??
        socket.handshake.headers.authorization;
      const verified = await verifySocketToken(raw ?? null);
      socket.data.user = { id: verified.userId, sessionId: verified.sessionId };
      next();
    } catch (err) {
      next(err as Error);
    }
  });

  io.on("connection", (socket) => {
    registerSocketHandlers(io, socket);
    void attachPresence(socket);
  });

  presence.configure((userId, snapshot, guildIds) => {
    io.to(guildIds.map(roomForGuild)).emit("presence:update", {
      userId,
      ...snapshot,
    });
  });

  setupRedisAdapter(io).catch((err) => {
    logger.error({ err }, "Falha ao configurar Redis adapter");
  });

  // Re-export para testes/consumidores que precisam do DTO.
  void toMessageDTO;

  return { httpServer, io };
}
