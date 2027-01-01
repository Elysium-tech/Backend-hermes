import { z } from "zod";

const AVATAR_IMAGE_PATH_PATTERN =
  /^\/media\/image\/[a-f0-9-]{36}\.(jpg|png|gif|webp)$/;

export const updateProfileSchema = z.object({
  displayName: z
    .string()
    .min(2, "Nome deve ter no mínimo 2 caracteres")
    .max(50, "Nome deve ter no máximo 50 caracteres")
    .optional(),
  bio: z
    .string()
    .max(300, "Bio deve ter no máximo 300 caracteres")
    .optional()
    .nullable(),
  avatarUrl: z
    .union([z.string(), z.null()])
    .transform((value) => {
      if (value === null) return null;
      const trimmed = value.trim();
      return trimmed === "" ? null : trimmed;
    })
    .refine(
      (value) => value === null || AVATAR_IMAGE_PATH_PATTERN.test(value),
      "Avatar inválido. Envie um arquivo de imagem."
    )
    .optional(),
  nameColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Cor inválida (use #RRGGBB)")
    .optional()
    .nullable(),
  status: z
    .enum(["ONLINE", "OFFLINE", "IDLE", "DO_NOT_DISTURB"], {
      message: "Status inválido",
    })
    .optional(),
});

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
