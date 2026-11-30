/**
 * The nudity check every photo, video and event image goes through on this phone before it can
 * be uploaded. Nothing leaves the phone for it: a small model (Marqo's NSFW detector, a ViT-Tiny
 * at 384×384, Apache-2.0; see scripts/export-nsfw-model.py) scores the picture, and anything
 * that looks like nudity or sexual content is refused with a message instead of going up.
 *
 * Videos are checked on frames spread through the clip. Voice notes have no picture.
 * If the check itself can't run (the model failed to load, a file it can't decode), the photo is
 * let through: a broken check must never stop every upload. Hosts can still remove photos and
 * guests can report them.
 */
import { AlphaType, ColorType, FilterMode, MipmapMode, Skia } from '@shopify/react-native-skia';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { getThumbnailAsync } from 'expo-video-thumbnails';

import { loadModel, type Session } from '../../../modules/face-runtime';

/** The model's input: a 384×384 square. */
const SIZE = 384;
/**
 * Blocked at or above this chance of nudity. On Marqo's 20,000-photo test set this catches about
 * 96–97% of NSFW images. On 450 everyday photos picked for hard cases (beach, babies in the bath,
 * bedrooms, weddings) it flagged 3 (0.7%), one of them lingerie.
 */
export const NSFW_BLOCK_AT = 0.7;
/** Frames checked in a video: one every 2 seconds, at least 3 and at most 10. */
const FRAME_EVERY_MS = 2000;
const MIN_FRAMES = 3;
const MAX_FRAMES = 10;

/** Thrown when a picture looks like nudity or sexual content. Its message is ready to show. */
export class BlockedContentError extends Error {
  constructor(kind: 'photo' | 'video' | 'image' = 'photo') {
    super(blockedMessage(kind));
    this.name = 'BlockedContentError';
  }
}

export function blockedMessage(kind: 'photo' | 'video' | 'image' = 'photo') {
  return `This ${kind} looks like it contains nudity or sexual content, so it wasn't uploaded. Please don't share photos like this. Klickers events are for everyone.`;
}

export function isBlocked(err: unknown): err is BlockedContentError {
  return err instanceof BlockedContentError;
}

let session: Promise<Session> | null = null;

function model() {
  session ??= (async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- bundled model file
    const asset = Asset.fromModule(require('../../../assets/models/nsfw_marqo_384.onnx'));
    await asset.downloadAsync();
    return loadModel((asset.localUri ?? asset.uri).replace(/^file:\/\//, ''));
  })().catch((err: unknown) => {
    session = null;
    throw err;
  });
  return session;
}

/**
 * The chance (0–1) that the picture at `uri` (a local file) shows nudity or sexual content.
 * Same preparation as the model was trained with: the short side scaled to 384 and the middle
 * square taken, RGB scaled to −1…1.
 */
export async function nsfwScore(uri: string): Promise<number> {
  const net = await model();
  // Downsampled while decoding, upright (HEIC and rotation handled), then the short side to 384.
  const decoded = await ImageManipulator.manipulate(uri, { maxWidth: SIZE * 3, maxHeight: SIZE * 3 }).renderAsync();
  const fit = decoded.width <= decoded.height ? { width: SIZE } : { height: SIZE };
  const small = await ImageManipulator.manipulate(decoded).resize(fit).renderAsync();
  const saved = await small.saveAsync({ format: SaveFormat.JPEG, compress: 0.95 });
  try {
    const image = Skia.Image.MakeImageFromEncoded(await Skia.Data.fromURI(saved.uri));
    if (!image) throw new Error('Could not open the picture');
    const w = image.width();
    const h = image.height();
    const side = Math.min(w, h);
    const surface = Skia.Surface.Make(SIZE, SIZE);
    if (!surface) throw new Error('Could not make a drawing surface');
    surface
      .getCanvas()
      .drawImageRectOptions(
        image,
        Skia.XYWHRect((w - side) / 2, (h - side) / 2, side, side),
        Skia.XYWHRect(0, 0, SIZE, SIZE),
        FilterMode.Linear,
        MipmapMode.None,
      );
    surface.flush();
    const rgba = surface
      .makeImageSnapshot()
      .readPixels(0, 0, { width: SIZE, height: SIZE, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul }) as Uint8Array | null;
    surface.dispose();
    if (!rgba) throw new Error('Could not read the pixels');

    const n = SIZE * SIZE;
    const input = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) {
      input[i] = rgba[i * 4]! / 127.5 - 1;
      input[n + i] = rgba[i * 4 + 1]! / 127.5 - 1;
      input[2 * n + i] = rgba[i * 4 + 2]! / 127.5 - 1;
    }
    const out = await net.run(input, [1, 3, SIZE, SIZE]);
    // [nsfw, sfw], already softmaxed.
    return out.probs![0]!;
  } finally {
    const f = new File(saved.uri);
    if (f.exists) f.delete();
  }
}

/** Frame times for a video of this length: spread evenly, never the very start or end. */
export function frameTimes(durationMs: number | undefined) {
  const ms = Math.max(0, durationMs ?? 0);
  const count = Math.min(MAX_FRAMES, Math.max(MIN_FRAMES, Math.ceil(ms / FRAME_EVERY_MS)));
  return Array.from({ length: count }, (_, i) => Math.round(((i + 0.5) / count) * ms));
}

/**
 * Throws BlockedContentError if the photo or video at `uri` looks like nudity or sexual content.
 * Voice notes pass straight through. If the check can't run, the picture is let through.
 */
export async function screenMedia(uri: string, kind: 'photo' | 'video' | 'voice' | 'image', durationMs?: number) {
  if (kind === 'voice') return;
  let worst = 0;
  try {
    if (kind === 'video') {
      for (const time of frameTimes(durationMs)) {
        const frame = await getThumbnailAsync(uri, { time, quality: 0.9 });
        try {
          worst = Math.max(worst, await nsfwScore(frame.uri));
        } finally {
          const f = new File(frame.uri);
          if (f.exists) f.delete();
        }
        if (worst >= NSFW_BLOCK_AT) break;
      }
    } else {
      worst = await nsfwScore(uri);
    }
  } catch (err) {
    console.warn('Nudity check could not run', err);
    return;
  }
  if (worst >= NSFW_BLOCK_AT) throw new BlockedContentError(kind);
}
