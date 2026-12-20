export function bounded(value: number, max: number, min = 1) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw RangeError('Expected ' + min + '..' + max);
  return value;
}

export function identifier(name: string) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_]{1,96}$/.test(name))
    throw Error('Invalid identifier');
  return name.toUpperCase();
}
