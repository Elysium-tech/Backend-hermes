import { createReadStream } from "node:fs";
import { Router, type NextFunction, type Request, type Response } from "express";
import express from "express";
import { authMiddleware } from "../middlewares/auth-middleware";
import { ApiResponseFactory } from "../@types/api/response.factory";
import { SchemaValidationError } from "../@types/errors/schema-validation-error";
import {
  AUDIO_MAX_BYTES,
  AudioTooLargeError,
  MediaTooLargeError,
  audioFormatFor,
  getVideoUploadMeta,
  imageFormatFor,
  imageMaxBytes,
  readAudioUpload,
  readImageUpload,
  saveAudioUpload,
  saveImageUpload,
  saveVideoUpload,
  videoFormatFor,
  videoMaxBytes,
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

mediaRoutes.post(
  "/image",
  authMiddleware,
  (req, res, next) =>
    express.raw({ type: () => true, limit: imageMaxBytes() })(req, res, next),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!imageFormatFor(req.headers["content-type"] as string | undefined)) {
        throw new SchemaValidationError(
          "Formato de imagem não suportado. Use JPG, PNG, GIF ou WebP."
        );
      }
      if (!Buffer.isBuffer(req.body)) {
        throw new SchemaValidationError("Arquivo de imagem inválido");
      }
      const maxBytes = imageMaxBytes();
      if (req.body.length > maxBytes) {
        throw new MediaTooLargeError("Imagem", maxBytes);
      }
      const saved = await saveImageUpload(
        req.body,
        req.headers["content-type"] as string | undefined
      );
      return res
        .status(201)
        .json(ApiResponseFactory.success(saved, "Imagem enviada", 201));
    } catch (err) {
      next(err);
    }
  }
);

mediaRoutes.get(
  "/image/:filename",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const image = await readImageUpload(req.params.filename as string);
      res.setHeader("Content-Type", image.contentType);
      res.setHeader("Content-Length", String(image.size));
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      return res.status(200).send(image.buffer);
    } catch (err) {
      next(err);
    }
  }
);

mediaRoutes.post(
  "/video",
  authMiddleware,
  (req, res, next) =>
    express.raw({ type: () => true, limit: videoMaxBytes() })(req, res, next),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!videoFormatFor(req.headers["content-type"] as string | undefined)) {
        throw new SchemaValidationError(
          "Formato de vídeo não suportado. Use MP4, WebM ou MOV."
        );
      }
      if (!Buffer.isBuffer(req.body)) {
        throw new SchemaValidationError("Arquivo de vídeo inválido");
      }
      const maxBytes = videoMaxBytes();
      if (req.body.length > maxBytes) {
        throw new MediaTooLargeError("Vídeo", maxBytes);
      }
      const saved = await saveVideoUpload(
        req.body,
        req.headers["content-type"] as string | undefined
      );
      return res
        .status(201)
        .json(ApiResponseFactory.success(saved, "Vídeo enviado", 201));
    } catch (err) {
      next(err);
    }
  }
);

mediaRoutes.get(
  "/video/:filename",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const video = await getVideoUploadMeta(req.params.filename as string);
      res.setHeader("Content-Type", video.contentType);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");

      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader)) {
        const [rawStart, rawEnd] = rangeHeader.replace(/^bytes=/i, "").split("-");
        const start = rawStart ? Number(rawStart) : 0;
        const end = rawEnd ? Math.min(Number(rawEnd), video.size - 1) : video.size - 1;
        if (
          Number.isNaN(start) ||
          Number.isNaN(end) ||
          start > end ||
          start >= video.size
        ) {
          res.setHeader("Content-Range", `bytes */${video.size}`);
          return res.status(416).end();
        }
        res.status(206);
        res.setHeader("Content-Range", `bytes ${start}-${end}/${video.size}`);
        res.setHeader("Content-Length", String(end - start + 1));
        return createReadStream(video.filePath, { start, end }).pipe(res);
      }

      res.setHeader("Content-Length", String(video.size));
      return createReadStream(video.filePath).pipe(res);
    } catch (err) {
      next(err);
    }
  }
);
