import { readFileSync } from 'node:fs';

// Decoded at fixture creation with Pillow/OpenCV. WAV and MP4 each contain four seconds.
export const images = JSON.parse(readFileSync(new URL('./transcript-images.json', import.meta.url), 'utf8'));
export const png = images['image/png'];
export const image = { kind: 'image', mimeType: 'image/png', data: png };
const sound = readFileSync(new URL('./transcript-voice.wav', import.meta.url));
const movie = readFileSync(new URL('./transcript-clip.mp4', import.meta.url));
export const audio = { kind: 'audio', mimeType: 'audio/wav', data: sound.toString('base64'), size: sound.length, name: 'voice.wav' };
export const video = { kind: 'video', mimeType: 'video/mp4', data: movie.toString('base64'), size: movie.length, name: 'clip.mp4' };

export function mediaResponse(request, media) {
  const bytes = Buffer.from(media.data, 'base64');
  const offset = request.params.offset ?? 0;
  const chunk = bytes.subarray(offset, offset + (request.params.length ?? bytes.length));
  return { kind: 'granted', media: { name: media.name, kind: media.kind, mimeType: media.mimeType, size: bytes.length },
    offset, length: chunk.length, bytes: new Uint8Array(chunk) };
}
