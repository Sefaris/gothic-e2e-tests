/** Game width and height in pixels, for example `640x480`. Settings accept 640×480 through 5120×2880. */
export type Resolution = `${number}x${number}`;

export function isResolution(value: unknown): value is Resolution {
  if (typeof value !== 'string' || !/^[1-9]\d{2,3}x[1-9]\d{2,3}$/.test(value)) return false;
  const [width = 0, height = 0] = value.split('x').map(Number);
  return width >= 640 && width <= 5120 && height >= 480 && height <= 2880;
}
