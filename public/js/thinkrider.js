export const CYCLING_POWER = 0x1818;
export const FEC = '6e40fec1-b5a3-f393-e0a9-e50e24dcca9e';
const receive = '6e40fec2-b5a3-f393-e0a9-e50e24dcca9e';
const transmit = '6e40fec3-b5a3-f393-e0a9-e50e24dcca9e';

export function cyclingPowerReader() {
  let previous = null;
  return value => {
    if (value.byteLength < 4) return {};
    const flags = value.getUint16(0, true);
    const sample = { power: value.getInt16(2, true) };
    const offset = 4 + (flags & 1 ? 1 : 0) + (flags & 4 ? 2 : 0) + (flags & 16 ? 6 : 0);
    if (!(flags & 32) || value.byteLength < offset + 4) return sample;
    const turns = value.getUint16(offset, true);
    const ticks = value.getUint16(offset + 2, true);
    if (previous) {
      const elapsed = (ticks - previous.ticks) & 0xffff;
      const revolutions = (turns - previous.turns) & 0xffff;
      const rpm = revolutions * 60 * 1024 / elapsed;
      if (elapsed && rpm <= 250) sample.cadence = rpm;
    }
    previous = { turns, ticks };
    return sample;
  };
}

function checksum(bytes) {
  return bytes.reduce((result, byte) => result ^ byte, 0);
}

export function targetFrame(watts) {
  if (!Number.isFinite(watts)) throw new Error('Enter a power target in watts.');
  const units = Math.round(Math.max(50, Math.min(2000, watts)) * 4);
  const frame = Uint8Array.of(0xa4, 9, 0x4f, 5, 0x31, 255, 255, 255, 255, 255, units & 255, units >> 8, 0);
  frame[12] = checksum(frame);
  return frame;
}

export function readEquipment(value) {
  const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (bytes.length !== 13 || bytes[0] !== 0xa4 || bytes[1] !== 9 || checksum(bytes)) return {};
  if (bytes[4] === 16) {
    const speed = value.getUint16(8, true);
    if (speed !== 0xffff) return { speed: speed * 0.0036 };
  }
  if (bytes[4] === 25 && bytes[6] !== 255) return { cadence: bytes[6] };
  if (bytes[4] === 71 && bytes[5] === 49 && [1, 2, 3].includes(bytes[7])) {
    return { error: 'The trainer rejected the power target. Check resistance before continuing.' };
  }
  return {};
}

export async function subscribePower(server, signal, onData) {
  const service = await server.getPrimaryService(CYCLING_POWER);
  const measurement = await service.getCharacteristic(0x2a63);
  const read = cyclingPowerReader();
  signal.throwIfAborted();
  measurement.addEventListener('characteristicvaluechanged', event => onData(read(event.target.value)), { signal });
  await measurement.startNotifications();
}

export async function enableResistance(server, signal, onData, onError) {
  const service = await server.getPrimaryService(FEC);
  const updates = await service.getCharacteristic(receive);
  const commands = await service.getCharacteristic(transmit);
  if (!updates.properties.notify || !(commands.properties.write || commands.properties.writeWithoutResponse)) {
    throw new Error('Required FE-C controls are unavailable.');
  }
  signal.throwIfAborted();
  let failed = false;
  const fail = error => {
    if (failed || signal.aborted) return;
    failed = true;
    onError(error);
  };
  updates.addEventListener('characteristicvaluechanged', event => {
    const sample = readEquipment(event.target.value);
    if (sample.error) fail(new Error(sample.error));
    else onData(sample);
  }, { signal });
  await updates.startNotifications();
  let queue = Promise.resolve();
  let latest = 0;
  return watts => {
    const frame = targetFrame(watts);
    const sequence = ++latest;
    queue = queue.then(async () => {
      if (failed || signal.aborted || sequence !== latest) return;
      const timeout = setTimeout(() => fail(new Error('Resistance update timed out. Reconnect the trainer.')), 5000);
      try {
        if (commands.properties.write) await commands.writeValueWithResponse(frame);
        else await commands.writeValueWithoutResponse(frame);
      } finally {
        clearTimeout(timeout);
      }
    }).catch(fail);
    return queue;
  };
}
