import { Router, type NextFunction, type Request, type Response } from "express";
import express from "express";
import { authMiddleware } from "../middlewares/auth-middleware";
import { ApiResponseFactory } from "../@types/api/response.factory";
import { SchemaValidationError } from "../@types/errors/schema-validation-error";
import {
  AUDIO_MAX_BYTES,
  AudioTooLargeError,
  audioFormatFor,
  readAudioUpload,
  saveAudioUpload,
} from "../realtime/media.service";

export const mediaRoutes = Router();

mediaRoutes.post(
  "/audio",
  authMiddleware,
  express.raw({ type: () => true, limit: AUDIO_MAX_BYTES }),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!audioFormatFor(req.headers["content-type"] as string | undefined)) {
        throw new SchemaValidationError(
          "Formato de áudio não suportado. Use webm, ogg, mp4/m4a, mp3 ou wav."
        );
      }
      if (!Buffer.isBuffer(req.body)) {
        throw new SchemaValidationError("Arquivo de áudio inválido");
      }
      if (req.body.length > AUDIO_MAX_BYTES) {
        throw new AudioTooLargeError();
      }
      const saved = await saveAudioUpload(
        req.body,
        req.headers["content-type"] as string | undefined
      );
      return res
        .status(201)
        .json(ApiResponseFactory.success(saved, "Áudio enviado", 201));
    } catch (err) {
      next(err);
    }
  }
);

mediaRoutes.get(
  "/audio/:filename",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const audio = await readAudioUpload(req.params.filename as string);
      res.setHeader("Content-Type", audio.contentType);
      res.setHeader("Content-Length", String(audio.size));
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      return res.status(200).send(audio.buffer);
    } catch (err) {
      next(err);
    }
  }
);
