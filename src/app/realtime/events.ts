import type { Server } from "socket.io";

let realtimeIO: Server | null = null;

/** Registrado por createRealtimeServer; permite que rotas REST emitam eventos. */
export function setRealtimeIO(io: Server | null): void {
  realtimeIO = io;
}

export function getRealtimeIO(): Server | null {
  return realtimeIO;
}

function guildRoom(guildId: string): string {
  return `guild:${guildId}`;
}

function userRoom(userId: string): string {
  return `user:${userId}`;
}

function channelRoom(channelId: string): string {
  return `channel:${channelId}`;
}

export function emitGuildEvent(
  guildId: string,
  event: string,
  payload: unknown
): void {
  realtimeIO?.to(guildRoom(guildId)).emit(event, payload);
}

export function emitUserEvent(
  userId: string,
  event: string,
  payload: unknown
): void {
  realtimeIO?.to(userRoom(userId)).emit(event, payload);
}

export function emitChannelEvent(
  channelId: string,
  event: string,
  payload: unknown
): void {
  realtimeIO?.to(channelRoom(channelId)).emit(event, payload);
}

/** Remove os sockets do usuário da room da guild (ex.: membro removido). */
export function removeUserFromGuildRoom(
  userId: string,
  guildId: string
): void {
  realtimeIO?.in(userRoom(userId)).socketsLeave(guildRoom(guildId));
}
