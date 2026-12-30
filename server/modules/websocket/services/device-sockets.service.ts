import type { WebSocket } from 'ws';

/**
 * Open sockets of paired phones, by device. A socket is authenticated once,
 * when it opens, so signing a phone out has to hang up on it as well.
 */
const socketsByDevice = new Map<string, Set<WebSocket>>();

/** Used by this module's gateway for every connection; the browser's name no device. */
export function trackDeviceSocket(ws: WebSocket, deviceId: unknown): void {
  if (typeof deviceId !== 'string' || !deviceId) {
    return;
  }
  const sockets = socketsByDevice.get(deviceId) ?? new Set();
  socketsByDevice.set(deviceId, sockets.add(ws));
  ws.once('close', () => {
    sockets.delete(ws);
    if (sockets.size === 0 && socketsByDevice.get(deviceId) === sockets) {
      socketsByDevice.delete(deviceId);
    }
  });
}

/** Cuts the connections of one device without waiting for it to agree. */
export function closeDeviceSockets(deviceId: string): void {
  for (const ws of [...socketsByDevice.get(deviceId) ?? []]) {
    ws.terminate();
  }
}
