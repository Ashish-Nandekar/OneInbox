import multer from 'multer';
import { NextFunction, Request, Response } from 'express';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 5,
    fields: 4,
  },
});

export function receiveAttachments(req: Request, res: Response, next: NextFunction) {
  upload.array('attachments', 5)(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      const message = error.code === 'LIMIT_FILE_SIZE'
        ? 'Each attachment must be 10 MB or smaller.'
        : error.code === 'LIMIT_FILE_COUNT'
          ? 'You can attach up to 5 files.'
          : error.message;
      return res.status(400).json({ success: false, error: { code: 'UPLOAD_FAILED', message } });
    }
    if (error) return next(error);
    next();
  });
}

export const MAX_TOTAL_ATTACHMENT_SIZE = 20 * 1024 * 1024;
