export const GUILD_SLUG_MIN_LENGTH = 2;
export const GUILD_SLUG_MAX_LENGTH = 50;
export const GUILD_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const GUILD_SLUG_FALLBACK = "servidor";

export const RESERVED_GUILD_SLUGS = new Set([
  "admin",
  "api",
  "assets",
  "auth",
  "call",
  "calls",
  "create",
  "edit",
  "invite",
  "invites",
  "login",
  "me",
  "media",
  "new",
  "profile",
  "register",
  "server",
  "servers",
  "settings",
  "static",
  "ws",
]);

export function isReservedGuildSlug(value: string): boolean {
  return RESERVED_GUILD_SLUGS.has(value);
}

export function isValidGuildSlug(value: string): boolean {
  return (
    value.length >= GUILD_SLUG_MIN_LENGTH &&
    value.length <= GUILD_SLUG_MAX_LENGTH &&
    GUILD_SLUG_PATTERN.test(value) &&
    !isReservedGuildSlug(value)
  );
}

export function slugifyGuildName(name: string): string {
  const normalized = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const truncated = normalized
    .slice(0, GUILD_SLUG_MAX_LENGTH)
    .replace(/-+$/g, "");
  return truncated.length >= GUILD_SLUG_MIN_LENGTH
    ? truncated
    : GUILD_SLUG_FALLBACK;
}

export function buildGuildSlugCandidate(base: string, suffix: number): string {
  const suffixText = suffix > 1 ? `-${suffix}` : "";
  const availableLength = GUILD_SLUG_MAX_LENGTH - suffixText.length;
  const trimmedBase =
    base
      .slice(0, availableLength)
      .replace(/-+$/g, "") || GUILD_SLUG_FALLBACK;
  return `${trimmedBase}${suffixText}`;
}

export async function generateUniqueGuildSlug(
  name: string,
  isTaken: (slug: string) => Promise<boolean>
): Promise<string> {
  const base = slugifyGuildName(name);
  for (let suffix = 1; suffix <= 9999; suffix += 1) {
    const candidate = buildGuildSlugCandidate(base, suffix);
    if (!isValidGuildSlug(candidate)) continue;
    if (!(await isTaken(candidate))) return candidate;
  }
  throw new Error("Não foi possível gerar um slug único");
}
