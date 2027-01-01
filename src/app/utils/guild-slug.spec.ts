import { describe, expect, it } from "vitest";
import {
  GUILD_SLUG_FALLBACK,
  GUILD_SLUG_MAX_LENGTH,
  buildGuildSlugCandidate,
  generateUniqueGuildSlug,
  isValidGuildSlug,
  slugifyGuildName,
} from "./guild-slug";

describe("guild-slug", () => {
  it("normaliza acentos, espaços e símbolos para minúsculas com hífens", () => {
    expect(slugifyGuildName("Comunidade Hermes")).toBe("comunidade-hermes");
    expect(slugifyGuildName("  Ação & Reação!! ")).toBe("acao-reacao");
    expect(slugifyGuildName("Café---do---Povo")).toBe("cafe-do-povo");
  });

  it("usa fallback quando o nome não gera um slug válido", () => {
    expect(slugifyGuildName("!!!")).toBe(GUILD_SLUG_FALLBACK);
    expect(slugifyGuildName("A")).toBe(GUILD_SLUG_FALLBACK);
    expect(slugifyGuildName("😀😀")).toBe(GUILD_SLUG_FALLBACK);
  });

  it("limita o tamanho sem deixar hífen no final", () => {
    expect(slugifyGuildName("a".repeat(80)).length).toBe(GUILD_SLUG_MAX_LENGTH);
    expect(slugifyGuildName(`${"a".repeat(49)} b`)).toHaveLength(49);
  });

  it("valida formato, tamanho e palavras reservadas", () => {
    expect(isValidGuildSlug("arcadium")).toBe(true);
    expect(isValidGuildSlug("comunidade-hermes-2")).toBe(true);
    expect(isValidGuildSlug("a")).toBe(false);
    expect(isValidGuildSlug("Comunidade")).toBe(false);
    expect(isValidGuildSlug("comunidade_hermes")).toBe(false);
    expect(isValidGuildSlug("-comunidade")).toBe(false);
    expect(isValidGuildSlug("comunidade-")).toBe(false);
    expect(isValidGuildSlug("admin")).toBe(false);
    expect(isValidGuildSlug("a".repeat(GUILD_SLUG_MAX_LENGTH + 1))).toBe(false);
  });

  it("gera sufixo numérico em colisão e ignora palavras reservadas", async () => {
    const taken = new Set(["comunidade-hermes", "comunidade-hermes-2"]);
    const slug = await generateUniqueGuildSlug("Comunidade Hermes", async (candidate) =>
      taken.has(candidate)
    );
    expect(slug).toBe("comunidade-hermes-3");

    const reserved = await generateUniqueGuildSlug("Admin", async () => false);
    expect(reserved).toBe("admin-2");
  });

  it("preserva o sufixo ao truncar o slug base", () => {
    const candidate = buildGuildSlugCandidate("a".repeat(60), 12);
    expect(candidate.length).toBeLessThanOrEqual(GUILD_SLUG_MAX_LENGTH);
    expect(candidate.endsWith("-12")).toBe(true);
  });
});
