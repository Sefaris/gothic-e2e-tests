import { crc32, deflateSync } from 'node:zlib';

export type CaptureAssessment = 'problematic-ddraw-world' | 'unknown-ddraw';
const assessments = new WeakMap<Buffer, CaptureAssessment>();
export const captureAssessment = (image: Buffer) => assessments.get(image);

function chunk(type: string, data: Buffer) {
  const block = Buffer.alloc(12 + data.length);
  block.writeUInt32BE(data.length);
  block.write(type, 4, 'ascii');
  data.copy(block, 8);
  block.writeUInt32BE(crc32(block.subarray(4, -4)), block.length - 4);
  return block;
}

export function png(metadata: unknown, pixels: Buffer): Buffer {
  if (
    !metadata ||
    typeof metadata !== 'object' ||
    !('width' in metadata) ||
    !('height' in metadata)
  )
    throw Error('Invalid screenshot');
  const { width, height } = metadata;
  if (typeof width !== 'number' || typeof height !== 'number') throw Error('Invalid screenshot');
  if (
    ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 8192) ||
    pixels.length !== width * height * 4
  )
    throw Error('Invalid screenshot');
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc(height * (1 + width * 3));
  let src = 0,
    dest = 0;
  for (let y = 0; y < height; y++) {
    dest++; // filter type 0
    for (let x = 0; x < width; x++, src += 4) {
      rows[dest++] = pixels[src + 2]!;
      rows[dest++] = pixels[src + 1]!;
      rows[dest++] = pixels[src]!;
    }
  }
  const assessment = 'captureAssessment' in metadata ? metadata.captureAssessment : undefined;
  if (
    assessment !== undefined &&
    assessment !== 'unknown-ddraw' &&
    assessment !== 'problematic-ddraw-world'
  )
    throw Error('Invalid screenshot assessment');
  const image = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    ...(assessment
      ? [chunk('tEXt', Buffer.from('GothicTestCaptureAssessment\0' + assessment, 'ascii'))]
      : []),
    chunk('IDAT', deflateSync(rows, { level: 2 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  if (assessment) assessments.set(image, assessment);
  return image;
}
