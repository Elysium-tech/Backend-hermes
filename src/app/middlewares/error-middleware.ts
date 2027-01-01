import { Request, Response, NextFunction } from "express";
import { logger } from "../../shared/logger";
import { ApiError } from "../@types/api/api-error";
import { ApiResponseFactory } from "../@types/api/response.factory";
import { InternalError } from "../@types/errors/internal-error";
import { PayloadTooLargeError } from "../@types/errors/payload-too-large-error";

export function errorMiddleware(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction
) {
  if (err instanceof ApiError) {
    // 429 carrega o retryAfterSeconds em `details`; expor no header ajuda o
    // cliente a respeitar a janela sem interpretar o corpo.
    const details = err.details as { retryAfterSeconds?: number } | undefined;
    if (err.statusCode === 429 && details?.retryAfterSeconds) {
      res.setHeader("Retry-After", String(details.retryAfterSeconds));
    }

    return res.status(err.statusCode).json(ApiResponseFactory.error(err));
  }

  if ((err as { type?: string }).type === "entity.too.large") {
    const tooLarge = new PayloadTooLargeError(
      "Arquivo muito grande. Verifique o limite permitido para este tipo de mídia."
    );
    return res.status(413).json(ApiResponseFactory.error(tooLarge));
  }

  logger.error({ err }, "Erro interno não tratado");
  return res.status(500).json(ApiResponseFactory.error(new InternalError()));
}
