import { randomUUID } from "node:crypto";
import { prisma } from "../database/prisma";
import { ForbiddenError } from "../@types/errors/forbidden-error";
import { NotFoundError } from "../@types/errors/not-found-error";
import { env } from "../config";
import { assertGuildMembership } from "../permissions";

/** Contrato mínimo de socket necessário para criar/entrar na room de call. */
export interface CallRoomSocket {
  join: (room: string) => Promise<void> | void;
}

export interface CallRoomIdentity {
  room: string;
  guildId: string;
  channelId: string;
}

export interface CallParticipant {
  userId: string;
  displayName: string;
  username: string;
  avatarUrl: string | null;
  color: string | null;
  joinedAt: string;
}

interface StoredCallParticipant extends CallParticipant {
  socketId: string;
}

export interface CallChatAttachment {
  id: string;
  type: "IMAGE" | "VIDEO";
  url: string;
  mimeType: string;
  size: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
}

export interface CallChatMessage {
  id: string;
  clientMessageId: string;
  userId: string;
  displayName: string;
  username: string;
  avatarUrl: string | null;
  color: string | null;
  content: string;
  kind: "TEXT" | "AUDIO" | "IMAGE" | "VIDEO";
  audioUrl: string | null;
  audioDurationMs: number | null;
  attachments: CallChatAttachment[];
  createdAt: string;
}

interface CallRoomState {
  guildId: string;
  channelId: string;
  startedAt: string;
  participants: Map<string, StoredCallParticipant>;
  chat: CallChatMessage[];
}

const MAX_CALL_CHAT_MESSAGES = 200;

/** Estado em memória das calls ativas (participantes + chat da chamada). */
const callRooms = new Map<string, CallRoomState>();

export function resetCallRooms(): void {
  callRooms.clear();
}

/** Room de chamada por guild+canal: `call:{guildId}:{channelId}`. */
export function roomForCall(guildId: string, channelId: string): string {
  return `call:${guildId}:${channelId}`;
}

/**
 * Valida que a guild existe, que o canal pertence a ela e que o usuário é
 * ChannelMember do canal. Lança NotFoundError/ForbiddenError.
 */
export async function assertCallParticipant(
  guildId: string,
  channelId: string,
  userId: string
) {
  const guild = await prisma.guild.findUnique({ where: { id: guildId } });
  if (!guild) {
    throw new NotFoundError("Servidor não encontrado");
  }

  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { id: true, guildId: true },
  });
  if (!channel || channel.guildId !== guildId) {
    throw new NotFoundError("Canal não encontrado");
  }

  const member = await prisma.channelMember.findUnique({
    where: { channelId_userId: { channelId, userId } },
  });
  if (!member) {
    throw new ForbiddenError("Sem acesso a este canal");
  }

  return member;
}

/**
 * Cria/entra na room de call após validar guild/canal/membership.
 * O `socket.join` é feito aqui para o handler ficar só com parse + ack.
 */
export async function createCallRoom(input: {
  guildId: string;
  channelId: string;
  userId: string;
  socket: CallRoomSocket;
}): Promise<CallRoomIdentity> {
  await assertCallParticipant(input.guildId, input.channelId, input.userId);

  const room = roomForCall(input.guildId, input.channelId);
  await input.socket.join(room);

  return { room, guildId: input.guildId, channelId: input.channelId };
}

function toPublicParticipant(entry: StoredCallParticipant): CallParticipant {
  return {
    userId: entry.userId,
    displayName: entry.displayName,
    username: entry.username,
    avatarUrl: entry.avatarUrl,
    color: entry.color,
    joinedAt: entry.joinedAt,
  };
}

function stateForRoom(room: string, guildId: string, channelId: string): CallRoomState {
  const existing = callRooms.get(room);
  if (existing) return existing;
  const state: CallRoomState = {
    guildId,
    channelId,
    startedAt: new Date().toISOString(),
    participants: new Map(),
    chat: [],
  };
  callRooms.set(room, state);
  return state;
}

export function getCallStartedAt(room: string): string | null {
  return callRooms.get(room)?.startedAt ?? null;
}

/** Deduplica por userId (mesma pessoa em duas abas conta uma vez). */
export function listCallParticipants(room: string): CallParticipant[] {
  const state = callRooms.get(room);
  if (!state) return [];
  const byUser = new Map<string, StoredCallParticipant>();
  for (const entry of state.participants.values()) {
    const current = byUser.get(entry.userId);
    if (!current || entry.joinedAt < current.joinedAt) {
      byUser.set(entry.userId, entry);
    }
  }
  return [...byUser.values()]
    .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))
    .map(toPublicParticipant);
}

export function joinCallParticipant(input: {
  room: string;
  guildId: string;
  channelId: string;
  userId: string;
  socketId: string;
  displayName: string;
  username: string;
  avatarUrl?: string | null;
  color?: string | null;
}): CallParticipant[] {
  const state = stateForRoom(input.room, input.guildId, input.channelId);
  state.participants.set(input.socketId, {
    socketId: input.socketId,
    userId: input.userId,
    displayName: input.displayName,
    username: input.username,
    avatarUrl: input.avatarUrl ?? null,
    color: input.color ?? null,
    joinedAt: new Date().toISOString(),
  });
  return listCallParticipants(input.room);
}

export function removeCallParticipant(
  room: string,
  socketId: string
): { guildId: string; channelId: string; participants: CallParticipant[] } | null {
  const state = callRooms.get(room);
  if (!state) return null;
  const { guildId, channelId } = state;
  state.participants.delete(socketId);
  if (state.participants.size === 0) {
    callRooms.delete(room);
  }
  return { guildId, channelId, participants: listCallParticipants(room) };
}

export function findCallParticipantByUser(
  room: string,
  userId: string
): CallParticipant | null {
  const state = callRooms.get(room);
  if (!state) return null;
  for (const entry of state.participants.values()) {
    if (entry.userId === userId) return toPublicParticipant(entry);
  }
  return null;
}

export function updateCallParticipantProfile(
  userId: string,
  patch: {
    displayName?: string;
    avatarUrl?: string | null;
    color?: string | null;
  }
): Array<{ room: string; guildId: string; channelId: string }> {
  const updatedRooms: Array<{ room: string; guildId: string; channelId: string }> = [];
  for (const [room, state] of callRooms) {
    let touched = false;
    for (const entry of state.participants.values()) {
      if (entry.userId !== userId) continue;
      if (patch.displayName !== undefined) entry.displayName = patch.displayName;
      if (patch.avatarUrl !== undefined) entry.avatarUrl = patch.avatarUrl;
      if (patch.color !== undefined) entry.color = patch.color;
      touched = true;
    }
    if (touched) {
      updatedRooms.push({
        room,
        guildId: state.guildId,
        channelId: state.channelId,
      });
    }
  }
  return updatedRooms;
}

/** Participantes agrupados por channelId para todos os canais da guild. */
export function getGuildCallParticipants(
  guildId: string
): Record<string, CallParticipant[]> {
  const result: Record<string, CallParticipant[]> = {};
  for (const [room, state] of callRooms) {
    if (state.guildId !== guildId) continue;
    const participants = listCallParticipants(room);
    if (participants.length > 0) {
      result[state.channelId] = participants;
    }
  }
  return result;
}

/** Valida acesso à guild e devolve os participantes de call por canal. */
export async function listGuildCallParticipantsForUser(
  guildIdOrSlug: string,
  userId: string
): Promise<{ channels: Record<string, CallParticipant[]> }> {
  const { guild } = await assertGuildMembership(guildIdOrSlug, userId);
  return { channels: getGuildCallParticipants(guild.id) };
}

export function listCallChatMessages(room: string): CallChatMessage[] {
  const state = callRooms.get(room);
  if (!state) return [];
  return [...state.chat];
}

export function appendCallChatMessage(
  room: string,
  input: {
    clientMessageId: string;
    userId: string;
    displayName: string;
    username: string;
    avatarUrl?: string | null;
    color?: string | null;
    content: string;
    audio?: { url: string; durationMs: number };
    attachments?: Array<{
      type: "IMAGE" | "VIDEO";
      url: string;
      mimeType: string;
      size: number;
      width?: number | null;
      height?: number | null;
      durationMs?: number | null;
    }>;
  }
): { message: CallChatMessage; deduplicated: boolean } {
  const state = callRooms.get(room);
  if (!state) {
    throw new NotFoundError("Chamada não encontrada");
  }
  const existing = state.chat.find(
    (message) => message.clientMessageId === input.clientMessageId
  );
  if (existing) {
    return { message: existing, deduplicated: true };
  }
  const attachments: CallChatAttachment[] = (input.attachments ?? []).map((item) => ({
    id: randomUUID(),
    type: item.type,
    url: item.url,
    mimeType: item.mimeType,
    size: item.size,
    width: item.width ?? null,
    height: item.height ?? null,
    durationMs: item.durationMs ?? null,
  }));
  const kind: CallChatMessage["kind"] = input.audio
    ? "AUDIO"
    : attachments.some((item) => item.type === "VIDEO")
      ? "VIDEO"
      : attachments.some((item) => item.type === "IMAGE")
        ? "IMAGE"
        : "TEXT";
  const message: CallChatMessage = {
    id: randomUUID(),
    clientMessageId: input.clientMessageId,
    userId: input.userId,
    displayName: input.displayName,
    username: input.username,
    avatarUrl: input.avatarUrl ?? null,
    color: input.color ?? null,
    content: input.audio || attachments.length > 0 ? input.content.trim() : input.content,
    kind,
    audioUrl: input.audio?.url ?? null,
    audioDurationMs: input.audio?.durationMs ?? null,
    attachments,
    createdAt: new Date().toISOString(),
  };
  state.chat.push(message);
  if (state.chat.length > MAX_CALL_CHAT_MESSAGES) {
    state.chat.splice(0, state.chat.length - MAX_CALL_CHAT_MESSAGES);
  }
  return { message, deduplicated: false };
}

export interface CallSignal {
  from: string;
  to: string;
  type: string;
  data?: unknown;
}

/** Último sinal trocado por par (from -> to), para retomada/replay. */
const lastSignals = new Map<string, CallSignal>();

function signalKey(from: string, to: string): string {
  return `${from}:${to}`;
}

export function storeLastSignal(signal: CallSignal): void {
  lastSignals.set(signalKey(signal.from, signal.to), signal);
}

export function getLastSignal(from: string, to: string): CallSignal | null {
  return lastSignals.get(signalKey(from, to)) ?? null;
}

/** Remove sinais em que o usuário participa (chamado no call:leave). */
export function clearCallSignals(userId: string): void {
  for (const key of [...lastSignals.keys()]) {
    const [from, to] = key.split(":");
    if (from === userId || to === userId) {
      lastSignals.delete(key);
    }
  }
}

export interface IceServerConfig {
  urls: string;
  username?: string;
  credential?: string;
}

/**
 * STUN padrão (stun:stun.l.google.com:19302) configurável por STUN_URL.
 * TURN fica pronto por env (TURN_URL + credenciais), mas não é usado agora.
 */
export function getIceServers(): IceServerConfig[] {
  const iceServers: IceServerConfig[] = [{ urls: env.STUN_URL }];

  if (env.TURN_URL) {
    iceServers.push({
      urls: env.TURN_URL,
      username: env.TURN_USERNAME,
      credential: env.TURN_CREDENTIAL,
    });
  }

  return iceServers;
}
