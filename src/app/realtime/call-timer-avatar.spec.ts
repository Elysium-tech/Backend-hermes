import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getCallStartedAt,
  joinCallParticipant,
  listCallParticipants,
  removeCallParticipant,
  resetCallRooms,
  updateCallParticipantProfile,
} from "./call.service";

describe("Call startedAt e avatarUrl em participantes (Itens 2 e 5)", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetCallRooms();
  });

  it("compartilha o mesmo startedAt para participantes na sala e reinicia após todos saírem", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T12:00:00.000Z"));

    joinCallParticipant({
      room: "call:g-1:ch-1",
      guildId: "g-1",
      channelId: "ch-1",
      userId: "u-1",
      socketId: "s-1",
      displayName: "Ana",
      username: "ana",
      avatarUrl: "https://cdn.example/ana.png",
    });
    const firstStartedAt = getCallStartedAt("call:g-1:ch-1");
    expect(firstStartedAt).toBe("2027-01-01T12:00:00.000Z");

    vi.setSystemTime(new Date("2027-01-01T12:02:30.000Z"));
    joinCallParticipant({
      room: "call:g-1:ch-1",
      guildId: "g-1",
      channelId: "ch-1",
      userId: "u-2",
      socketId: "s-2",
      displayName: "João",
      username: "joao",
      avatarUrl: "https://cdn.example/joao.png",
    });
    expect(getCallStartedAt("call:g-1:ch-1")).toBe("2027-01-01T12:00:00.000Z");

    removeCallParticipant("call:g-1:ch-1", "s-1");
    expect(getCallStartedAt("call:g-1:ch-1")).toBe("2027-01-01T12:00:00.000Z");

    removeCallParticipant("call:g-1:ch-1", "s-2");
    expect(getCallStartedAt("call:g-1:ch-1")).toBeNull();

    vi.setSystemTime(new Date("2027-01-01T12:05:00.000Z"));
    joinCallParticipant({
      room: "call:g-1:ch-1",
      guildId: "g-1",
      channelId: "ch-1",
      userId: "u-1",
      socketId: "s-3",
      displayName: "Ana",
      username: "ana",
    });
    expect(getCallStartedAt("call:g-1:ch-1")).toBe("2027-01-01T12:05:00.000Z");
  });

  it("atualiza avatarUrl e displayName de participante em chamadas ativas", () => {
    joinCallParticipant({
      room: "call:g-1:ch-1",
      guildId: "g-1",
      channelId: "ch-1",
      userId: "u-1",
      socketId: "s-1",
      displayName: "Ana",
      username: "ana",
      avatarUrl: null,
    });

    const affected = updateCallParticipantProfile("u-1", {
      displayName: "Ana Silva",
      avatarUrl: "https://cdn.example/ana-nova.png",
    });

    expect(affected).toEqual([
      { room: "call:g-1:ch-1", guildId: "g-1", channelId: "ch-1" },
    ]);
    expect(listCallParticipants("call:g-1:ch-1")[0]).toMatchObject({
      userId: "u-1",
      displayName: "Ana Silva",
      avatarUrl: "https://cdn.example/ana-nova.png",
    });
  });
});
