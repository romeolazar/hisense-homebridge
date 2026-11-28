'use strict';

const http = require('node:http');
const { AylaCrypto } = require('./ayla-crypto');

const PROPERTY_TYPES = {
  f_temp_in: 'decimal',
  f_humidity: 'integer',
  t_control_value: 'integer',
  t_sleep: 'integer',
};
const PROPERTY_QUERIES = Object.keys(PROPERTY_TYPES);
const PROPERTY_PATHS = new Set([
  '/local_lan/property/datapoint.json',
  '/local_lan/property/datapoint/ack.json',
  '/local_lan/node/property/datapoint.json',
  '/local_lan/node/property/datapoint/ack.json',
]);

class AylaClient {
  constructor(options) {
    this.address = options.address;
    this.lanKey = Buffer.from(options.lanKey, 'utf8');
    this.lanKeyId = Number(options.lanKeyId);
    this.callbackAddress = options.callbackAddress;
    this.callbackPort = Number(options.callbackPort);
    this.onUpdate = options.onUpdate;
    this.log = options.log;
    this.timer = null;
    this.refreshTimer = null;
    this.crypto = null;
    this.registered = false;
    this.stopped = false;
    this.commandSequence = 0;
    this.updateSequence = 0;
    this.commandId = 0;
    this.queue = [];
    this.commandsRequested = 0;
    this.propertiesReported = 0;
    this.reportedNames = new Set();
    this.lastErrorLog = 0;
    this.controlValue = null;
  }

  async start() {
    if (!this.callbackAddress) {
      throw new Error('Set callbackAddress to the Homebridge host IPv4 address reachable by the AC.');
    }
    this.queueStatus();
    await this.register();
    this.timer = setInterval(() => this.register(), 10000);
    this.timer.unref();
    this.refreshTimer = setInterval(() => {
      this.queueStatus();
      this.register();
    }, 600000);
    this.refreshTimer.unref();
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
  }

  queueStatus() {
    for (const name of PROPERTY_QUERIES) {
      this.queue.push({
        cmds: [{
          cmd: {
            method: 'GET',
            resource: 'property.json?name=' + name,
            uri: '/local_lan/property/datapoint.json',
            data: '',
            cmd_id: this.commandId++,
          },
        }],
      });
    }
  }

  setProperty(name, value) {
    return this.setProperties([{ name, value }]);
  }

  setProperties(properties) {
    if (!Number.isInteger(this.controlValue)) {
      return Promise.reject(new Error('The AC has not reported its control state yet.'));
    }
    let control = clearControlFlags(this.controlValue);
    for (const { name, value } of properties) {
      if (name === 't_sleep') {
        const sleepLevel = Number(value);
        if (!Number.isInteger(sleepLevel) || sleepLevel < 0 || sleepLevel > 4) {
          return Promise.reject(new Error('Sleep level must be between 0 and 4.'));
        }
        this.queue.push({
          properties: [{
            property: {
              base_type: 'integer',
              name,
              value: sleepLevel,
              id: AylaCrypto.newId(),
            },
          }],
        });
        this.onUpdate(name, sleepLevel);
        continue;
      }
      if (name[0] !== 't') {
        return Promise.reject(new Error('Unsupported writable property: ' + name));
      }
      control = setControlProperty(control, name, value);
      this.queue.push({
        properties: [{
          property: {
            base_type: 'integer',
            name: 't_control_value',
            value: control,
            id: AylaCrypto.newId(),
          },
        }],
      });
      control = clearControlFlags(control);
    }
    this.controlValue = control;
    this.publishControlState(control);
    this.log.info('Queued local control update: %s.',
      properties.map(({ name, value }) => name + '=' + value).join(', '));
    this.register().catch(() => {});
    return Promise.resolve();
  }

  async register() {
    if (this.stopped) return;
    const method = this.registered ? 'PUT' : 'POST';
    const payload = {
      local_reg: {
        ip: this.callbackAddress,
        notify: this.queue.length ? 1 : 0,
        port: this.callbackPort,
        uri: '/local_lan',
      },
    };
    try {
      const status = await this.requestDevice(method, '/local_reg.json', payload);
      if (status !== 202) throw new Error('Registration returned HTTP ' + status);
      if (!this.registered) {
        this.registered = true;
        this.log.info('Registered local callback with %s.', this.address);
      }
    } catch (error) {
      this.registered = false;
      const now = Date.now();
      if (now - this.lastErrorLog > 60000) {
        this.lastErrorLog = now;
        this.log.warn('Local registration with %s failed: %s', this.address, error.message);
      }
    }
  }

  requestDevice(method, path, payload) {
    const body = Buffer.from(JSON.stringify(payload));
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: this.address,
        port: 80,
        path,
        method,
        timeout: 5000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
          Accept: 'application/json',
          Connection: 'keep-alive',
        },
      }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('timeout', () => req.destroy(new Error('Request timed out')));
      req.on('error', reject);
      req.end(body);
    });
  }

  async handleRequest(req, res) {
    const requestPath = new URL(req.url, 'http://localhost').pathname;
    try {
      const body = await readJson(req);
      if (req.method === 'POST' && requestPath === '/local_lan/key_exchange.json') {
        this.handleKeyExchange(body, res);
      } else if (req.method === 'GET' && requestPath === '/local_lan/commands.json') {
        this.handleCommand(res);
      } else if (req.method === 'POST' && PROPERTY_PATHS.has(requestPath)) {
        const requestUrl = new URL(req.url, 'http://localhost');
        this.log.info('Received Ayla property callback: cmd_id=%s status=%s.',
          requestUrl.searchParams.get('cmd_id') || '?',
          requestUrl.searchParams.get('status') || '?');
        this.handlePropertyUpdate(body, res);
      } else {
        res.writeHead(404).end();
      }
    } catch (error) {
      this.log.warn('Rejected local device request: %s', error.message);
      if (!res.headersSent) res.writeHead(400).end();
    }
  }

  handleKeyExchange(body, res) {
    const key = body && body.key_exchange;
    if (!key || key.ver !== 1 || key.proto !== 1 || key.sec ||
        typeof key.random_1 !== 'string' || !Number.isInteger(key.time_1) ||
        !Number.isInteger(key.key_id)) {
      res.writeHead(400).end();
      return;
    }
    if (key.key_id !== this.lanKeyId) {
      this.log.error('Device requested a new LAN key ID; refresh it through the Hisense app.');
      res.writeHead(404).end();
      return;
    }
    const random2 = AylaCrypto.newRandom();
    const time2 = Number(process.hrtime.bigint() % (1n << 40n));
    this.crypto = new AylaCrypto(this.lanKey, key.random_1, random2, key.time_1, time2);
    jsonResponse(res, 200, { random_2: random2, time_2: time2 });
    this.log.info('Completed local key exchange with %s.', this.address);
  }

  handleCommand(res) {
    if (!this.crypto) {
      res.writeHead(503).end();
      return;
    }
    const data = this.queue.shift() || {};
    this.commandsRequested += 1;
    if (this.commandsRequested <= 8) {
      const updates = (data.properties || []).map((entry) => {
        const property = entry.property || {};
        return property.name + '=' + property.value;
      });
      this.log.info('Served local command %s (%s); %s remain queued.',
        this.commandsRequested, updates.join(', ') || 'status query', this.queue.length);
    }
    const message = { seq_no: this.commandSequence++, data };
    jsonResponse(res, 200, this.crypto.encode(message));
  }

  handlePropertyUpdate(body, res) {
    if (!this.crypto) {
      res.writeHead(503).end();
      return;
    }
    const update = this.crypto.decode(body);
    if (!update || !Number.isInteger(update.seq_no) || !update.data ||
        typeof update.data !== 'object') {
      res.writeHead(400).end();
      return;
    }
    if (this.updateSequence > update.seq_no && update.seq_no > 0) {
      res.writeHead(200).end();
      return;
    }
    this.updateSequence = update.seq_no;
    const property = update.data;
    if (typeof property.name === 'string' && Object.hasOwn(PROPERTY_TYPES, property.name)) {
      if (!this.reportedNames.has(property.name)) {
        this.reportedNames.add(property.name);
        this.log.info('Received local property %s=%s.', property.name, property.value);
      }
      if (property.name === 't_control_value') {
        this.controlValue = Number(property.value);
        this.log.info('AC reported t_control_value=%s (power=%s mode=%s setpoint=%s).',
          this.controlValue,
          (this.controlValue >>> 6) & 1,
          (this.controlValue >>> 9) & 7,
          (this.controlValue >>> 17) & 63);
        this.publishControlState(this.controlValue);
      } else {
        this.onUpdate(property.name, Number(property.value));
      }
      this.propertiesReported += 1;
      if (this.propertiesReported === 1) {
        this.log.info('Received first local property update (%s).', property.name);
      }
    }
    res.writeHead(200).end();
  }

  publishControlState(value) {
    if (!Number.isInteger(value)) return;
    this.onUpdate('t_power', (value >> 6) & 1);
    this.onUpdate('t_work_mode', (value >> 9) & 7);
    this.onUpdate('t_temp', (value >> 17) & 63);
    this.onUpdate('t_fan_speed', (value >> 1) & 15);
    this.onUpdate('t_fan_power', (value >> 25) & 1);
    this.onUpdate('t_fan_leftright', (value >> 27) & 1);
    this.onUpdate('t_temp_heatcold', (value >> 13) & 1);
    this.onUpdate('t_eco', (value >> 15) & 1);
    this.onUpdate('t_fan_mute', (value >> 29) & 1);
    this.onUpdate('t_temptype', (value >>> 31) & 1);
  }
}

function setControlProperty(control, name, value) {
  const numeric = Number(value);
  const fields = {
    t_fan_speed: [0, 31, numeric],
    t_power: [5, 3, numeric],
    t_work_mode: [8, 15, numeric],
    t_temp_heatcold: [12, 3, numeric],
    t_eco: [14, 3, numeric],
    t_temp: [16, 127, numeric],
    t_fan_power: [24, 3, numeric],
    t_fan_leftright: [26, 3, numeric],
    t_fan_mute: [28, 3, numeric],
    t_temptype: [30, 3, numeric],
  };
  const field = fields[name];
  if (!field || !Number.isInteger(numeric)) {
    throw new Error('Unsupported writable property: ' + name);
  }
  const [shift, mask, valueBits] = field;
  return ((control & ~(mask << shift)) | (((valueBits << 1) | 1) << shift)) >>> 0;
}

function clearControlFlags(control) {
  return (control & 2868817502) >>> 0;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 65536) {
        reject(new Error('Request body too large.'));
        req.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('Invalid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function jsonResponse(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': body.length,
    Connection: 'keep-alive',
  });
  res.end(body);
}

module.exports = { AylaClient };
