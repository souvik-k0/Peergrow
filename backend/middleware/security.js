const fs = require('fs');

/**
 * Lightweight in-memory rate limiter suitable for single-process shared hosting.
 */
function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 30, message = 'Too many requests. Please try again later.' } = {}) {
  const hits = new Map();

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, Math.min(windowMs, 5 * 60 * 1000));
  if (typeof timer.unref === 'function') timer.unref();

  return (req, res, next) => {
    const now = Date.now();
    const key = `${req.ip || 'unknown'}:${req.baseUrl}${req.path}`;
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ error: message });
    }
    return next();
  };
}

/**
 * Verifies image magic bytes on disk (JPEG or PNG) to reject spoofed MIME uploads.
 */
function validateUploadedImage(req, res, next) {
  if (!req.file) return next();
  const filePath = req.file.path;
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(8);
    const bytesRead = fs.readSync(fd, buf, 0, 8, 0);
    fs.closeSync(fd);

    const isJpeg = bytesRead >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = bytesRead >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;

    if (!isJpeg && !isPng) {
      fs.unlink(filePath, () => {});
      return res.status(400).json({ error: 'Invalid image file. Only genuine JPG and PNG images are allowed.' });
    }
    return next();
  } catch (error) {
    fs.unlink(filePath, () => {});
    return res.status(400).json({ error: 'Could not verify uploaded image.' });
  }
}

module.exports = { createRateLimiter, validateUploadedImage };
