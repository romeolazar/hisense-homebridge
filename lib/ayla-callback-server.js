'use strict';

const http = require('node:http');

class AylaCallbackServer {
  constructor({ address, port, clients, log }) {
    this.address = address;
    this.port = Number(port);
    this.clients = new Map();
    this.log = log;
    this.server = null;

    for (const client of clients) {
      const key = normalizeAddress(client.address);
      if (this.clients.has(key)) throw new Error('Two configured devices use the same IP address.');
      this.clients.set(key, client);
    }
  }

  async start() {
    if (!this.address) throw new Error('Choose the Homebridge LAN address reachable by the AC.');
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) {
      throw new Error('Callback port must be between 1 and 65535.');
    }
    await new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.handleRequest(req, res));
      this.server.once('error', reject);
      this.server.listen(this.port, '0.0.0.0', resolve);
    });
    this.log.info('Ayla callback listener ready on port %s for %s device(s).',
      this.port, this.clients.size);
  }

  async stop() {
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(resolve));
    this.server = null;
  }

  handleRequest(req, res) {
    const client = this.clients.get(normalizeAddress(req.socket.remoteAddress));
    if (!client) {
      res.writeHead(404).end();
      return;
    }
    client.handleRequest(req, res);
  }
}

function normalizeAddress(value) {
  return String(value || '').replace(/^::ffff:/i, '').toLowerCase();
}

module.exports = { AylaCallbackServer };
