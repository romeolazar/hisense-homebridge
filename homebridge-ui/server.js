'use strict';

const dgram = require('node:dgram');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { discoverDevices } = require('../lib/ayla-cloud');

const sessions = new Map();
const SESSION_TTL_MS = 10 * 60 * 1000;

async function main() {
  const { HomebridgePluginUiServer, RequestError } = await import('@homebridge/plugin-ui-utils');

  class HisenseUiServer extends HomebridgePluginUiServer {
    constructor() {
      super();
      this.onRequest('/discover', async (payload) => {
        const email = String(payload.email || '').trim();
        const password = String(payload.password || '');
        payload.email = '';
        payload.password = '';
        try {
          const result = await discoverDevices({
            app: String(payload.app || ''),
            email,
            password,
          });
          pruneSessions();
          const sessionId = randomUUID();
          sessions.set(sessionId, { createdAt: Date.now(), devices: result.devices });
          return {
            sessionId,
            devices: result.devices.map((device, index) => ({
              id: String(index),
              name: device.name,
              address: device.address,
              macAddress: device.macAddress,
              model: device.model,
              firmwareRevision: device.firmwareRevision,
            })),
          };
        } catch (error) {
          throw new RequestError(error.publicMessage || 'Hisense discovery failed.', { status: 400 });
        }
      });

      this.onRequest('/selected-devices', async (payload) => {
        pruneSessions();
        const session = sessions.get(String(payload.sessionId || ''));
        if (!session) throw new RequestError('Discovery expired. Sign in and search again.', { status: 410 });
        const ids = Array.isArray(payload.ids) ? [...new Set(payload.ids.map(String))] : [];
        const selected = ids.map((id) => session.devices[Number(id)])
          .filter((device) => device && Number.isInteger(Number(device.lanKeyId)) && device.lanKey);
        if (!selected.length) throw new RequestError('Select at least one discovered device.', { status: 400 });
        sessions.delete(String(payload.sessionId));
        return selected;
      });

      this.onRequest('/suggest-callback', async (payload) => {
        const address = String(payload.address || '');
        if (!net.isIPv4(address)) throw new RequestError('Device IP must be IPv4.', { status: 400 });
        try {
          const hostAddress = process.env.HISENSE_CALLBACK_ADDRESS;
          if (hostAddress && !net.isIPv4(hostAddress)) throw new Error('Invalid HISENSE_CALLBACK_ADDRESS');
          return { address: hostAddress || await routeAddress(address) };
        } catch {
          throw new RequestError('Could not detect the Homebridge LAN address. Use host networking; on Docker Desktop for Mac set HISENSE_CALLBACK_ADDRESS in the container environment.', { status: 400 });
        }
      });

      this.onRequest('/check-port', async (payload) => {
        const port = 8126;
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new RequestError('Enter a port from 1 to 65535.', { status: 400 });
        }
        try {
          await checkPort(port);
          return { available: true };
        } catch {
          return { available: false };
        }
      });

      this.ready();
    }
  }

  return new HisenseUiServer();
}

function routeAddress(target) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    socket.once('error', (error) => {
      socket.close();
      reject(error);
    });
    socket.connect(9, target, () => {
      const address = socket.address().address;
      socket.close();
      if (!net.isIPv4(address) || address === '0.0.0.0') reject(new Error('No IPv4 route'));
      else resolve(address);
    });
  });
}

function checkPort(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => server.close(resolve));
  });
}

function pruneSessions() {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.createdAt > SESSION_TTL_MS) sessions.delete(id);
  }
}

main().catch((error) => {
  // Never print request payloads; they can contain cloud credentials.
  process.stderr.write(`Hisense UI server could not start: ${error.message}\n`);
  process.exitCode = 1;
});
