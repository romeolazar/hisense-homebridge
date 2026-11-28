'use strict';

const { isIPv4 } = require('node:net');
const { AylaClient } = require('./lib/ayla-client');
const { AylaCallbackServer } = require('./lib/ayla-callback-server');
const { HisenseAccessory } = require('./lib/hisense-accessory');

const PLUGIN_NAME = 'homebridge-hisense-aircon-local';
const PLATFORM_NAME = 'HisenseAircon';
const PLATFORM_LABEL = 'Hisense Air Conditioners';
const CALLBACK_PORT = 8126;

module.exports = (api) => {
  api.registerPlatform(PLUGIN_NAME, PLATFORM_NAME, HisensePlatform);
};

class HisensePlatform {
  constructor(log, config, api) {
    this.log = log;
    this.config = { ...(config || {}), name: PLATFORM_LABEL, callbackPort: CALLBACK_PORT };
    this.api = api;
    this.hap = api.hap;
    this.cached = new Map();
    this.clients = [];
    this.callbackServer = null;

    api.on('didFinishLaunching', () => {
      this.start().catch((error) => this.log.error('Platform startup failed: %s', error.message));
    });
    api.on('shutdown', () => this.stop());
  }

  configureAccessory(accessory) {
    this.cached.set(accessory.UUID, accessory);
  }

  async start() {
    const devices = Array.isArray(this.config.devices) ? this.config.devices : [];
    if (!devices.length) {
      this.log.warn('No devices configured. Add at least one entry under platforms[].devices.');
      return;
    }
    const configured = new Set();
    const pendingAccessories = [];
    for (const device of devices) {
      validateDevice(device);
      const uuid = this.hap.uuid.generate(normalizeMac(device.macAddress));
      let accessory = this.cached.get(uuid);
      const isNew = !accessory;
      if (isNew) accessory = new this.api.platformAccessory(device.name, uuid);
      if (!isNew && accessory.displayName !== device.name) accessory.displayName = device.name;
      accessory.context.device = {
        name: device.name,
        macAddress: normalizeMac(device.macAddress),
      };

      let controller;
      const client = new AylaClient({
        address: device.address,
        macAddress: device.macAddress,
        lanKey: device.lanKey,
        lanKeyId: device.lanKeyId,
        callbackAddress: this.config.callbackAddress,
        callbackPort: CALLBACK_PORT,
        onUpdate: (name, value) => controller.update(name, value),
        log: this.log,
      });
      controller = new HisenseAccessory(this, accessory, device, client);
      this.clients.push(client);

      if (isNew) pendingAccessories.push(accessory);
      configured.add(uuid);
    }

    if (pendingAccessories.length) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, pendingAccessories);
    }

    this.callbackServer = new AylaCallbackServer({
      address: this.config.callbackAddress,
      port: CALLBACK_PORT,
      clients: this.clients,
      log: this.log,
    });
    await this.callbackServer.start();
    await Promise.all(this.clients.map(async (client) => {
      try {
        await client.start();
      } catch (error) {
        this.log.error('Local connection to %s failed: %s', client.address, error.message);
      }
    }));

    for (const [uuid, accessory] of this.cached) {
      if (!configured.has(uuid)) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
    }
  }

  async stop() {
    await Promise.all(this.clients.map((client) => client.stop()));
    if (this.callbackServer) await this.callbackServer.stop();
    this.callbackServer = null;
    this.clients = [];
  }
}

function normalizeMac(value) {
  return String(value || '').replace(/[^a-f0-9]/gi, '').toLowerCase();
}

function validateDevice(device) {
  if (!device || !device.name || !isIPv4(device.address) || !device.macAddress ||
      normalizeMac(device.macAddress).length !== 12 || !device.lanKey ||
      !Number.isInteger(Number(device.lanKeyId)) || Number(device.lanKeyId) < 1) {
    throw new Error('Each device needs name, address, macAddress, lanKey, and numeric lanKeyId.');
  }
}

