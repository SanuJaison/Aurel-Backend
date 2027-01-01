import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Request, Response } from 'express'
import { fileTypeFromFile } from 'file-type'
import { v2 as cloudinary, type UploadApiOptions, type UploadApiResponse } from 'cloudinary'
import { mediaRoot, settings } from '../config'
import { HttpError, check } from '../middleware/http'
import type { Stored } from '../models'

cloudinary.config({
  cloud_name: settings.CLOUDINARY_CLOUD_NAME,
  api_key: settings.CLOUDINARY_API_KEY,
  api_secret: settings.CLOUDINARY_API_SECRET,
  secure: true,
})
type Storage = Omit<Stored, '_id' | 'userId' | 'createdAt' | 'updatedAt'>
const formats: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
}
export const incoming = resolve(mediaRoot, 'incoming')
export async function prepareStorage() {
  await mkdir(incoming, { recursive: true })
}
// Each asset keeps its original provider, even if the default for new uploads changes.
export function requireStorage(provider: Storage['provider']) {
  const ready = provider === 'local' ? settings.localStorageReady : settings.cloudinaryReady
  check(ready, 503, 'Media storage is unavailable. Contact the administrator.')
}
function uploadVideo(path: string, options: UploadApiOptions) {
  // A single multipart request can exceed the provider limit even for a valid 100 MiB file.
  return new Promise<UploadApiResponse>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_chunked_stream(
      { ...options, chunk_size: 8 * 1024 * 1024, timeout: 100_000 },
      (error, result) => {
        if (error || !result?.public_id) {
          reject(new HttpError(502, 'Video upload failed. Please try again.'))
          stream.destroy()
          return
        }
        resolve(result)
      },
    )
    // The stream finishes before Cloudinary acknowledges the final chunk.
    pipeline(createReadStream(path, { highWaterMark: 1024 * 1024 }), stream).catch(reject)
  })
}
export async function store(file: Express.Multer.File, type: string, userId: string): Promise<Storage> {
  const format = (await fileTypeFromFile(file.path).catch(() => undefined))?.ext
  check(
    format && Object.hasOwn(formats, format),
    400,
    'File type not supported. Select a photo, video, sound or font file.',
  )
  const mime = formats[format!]
  const kind = mime.split('/')[0] as 'image' | 'video' | 'font' | 'audio'
  check(
    type === 'media' ? kind === 'image' || kind === 'video' : kind === type,
    400,
    'File type does not match this library.',
  )
  check(kind !== 'font' || file.size <= 10 * 1024 * 1024, 413, 'Fonts must be smaller than 10 MB.')
  check(kind !== 'audio' || file.size <= 2 * 1024 * 1024, 413, 'Choose a notification sound up to 2 MB.')
  const resource = kind === 'font' ? 'raw' : kind === 'audio' ? 'video' : kind
  const provider = settings.MEDIA_STORAGE
  requireStorage(provider)
  let key = randomUUID().toString()
  if (provider === 'cloudinary') {
    // Cloudinary raw IDs include their extension. Image and video IDs exclude it.
    const suffix = resource === 'raw' ? '.' + format : ''
    const options: UploadApiOptions = {
      public_id: 'aurel/' + userId + '/' + key + suffix,
      resource_type: resource,
      type: 'authenticated',
      overwrite: false,
    }
    const r =
      kind === 'video' && file.size > 20 * 1024 * 1024
        ? await uploadVideo(file.path, options)
        : await cloudinary.uploader.upload(file.path, options)
    key = r.public_id
  } else await rename(file.path, resolve(mediaRoot, key))
  const name = file.originalname.replace(/[\u0000-\u001f/\\]/g, '_').slice(0, 250) || key
  return { key, provider, resource, format: format!, name, size: file.size, kind, mime }
}
export async function discard(file: Storage) {
  requireStorage(file.provider)
  if (file.provider === 'cloudinary') {
    const response = await cloudinary.uploader.destroy(file.key, {
      type: 'authenticated',
      resource_type: file.resource,
      invalidate: true,
    })
    check(['ok', 'not found'].includes(response.result), 502, 'Unable to delete this file. Try again.')
  } else await rm(resolve(mediaRoot, file.key), { force: true })
}
export async function deliver(req: Request, res: Response, file: Stored) {
  requireStorage(file.provider)
  res.set({
    'Cache-Control': 'private, no-store',
    'Content-Type': file.mime,
    'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(file.name),
    'Content-Security-Policy': "default-src 'none'; sandbox",
  })
  if (file.provider === 'local') {
    res.sendFile(file.key, { root: mediaRoot, dotfiles: 'deny', cacheControl: false, acceptRanges: true })
    return
  }
  // Keep signed delivery URLs on the server. Authorize the owner or an audited admin before calling deliver.
  const url = cloudinary.url(file.key, {
    secure: true,
    sign_url: true,
    resource_type: file.resource,
    type: 'authenticated',
    format: file.resource === 'raw' ? undefined : file.format,
  })
  const headers = new Headers({ 'Accept-Encoding': 'identity' })
  if (req.headers.range) headers.set('Range', req.headers.range)
  const response = await fetch(url, { headers })
  if (!response.ok || !response.body) throw new HttpError(502, 'Unable to read the stored file.')
  for (const name of ['content-length', 'content-range', 'accept-ranges']) {
    const field = response.headers.get(name)
    if (field) res.setHeader(name, field)
  }
  res.status(response.status)
  await pipeline(Readable.fromWeb(response.body as any), res)
}
