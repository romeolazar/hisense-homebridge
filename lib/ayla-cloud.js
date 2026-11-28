'use strict';

const https = require('node:https');
const { isIPv4 } = require('node:net');

// App IDs and app secrets are public client identifiers used by the upstream
// Home Assistant integration. User credentials are never part of this map.
// Source: cvladan/hassio-hacs-hisense-aircon/custom_components/hisense_aircon/app_mappings.py
const APPS = {
  'hisense-eu': {
    region: 'eu', prefix: 'Hisense', extra: 'mw',
    secret: 'c0ed4b2cff2b58faf67087aabc5688fb49b4cfad',
  },
  'hismart-eu': {
    region: 'eu', prefix: 'Hismart', extra: 'fA',
    secret: '3007e90461a665c41c082b220d8477918fa82998',
  },
  'hisense-us': {
    region: 'us', prefix: 'APP1', extra: 'pg',
    secret: '7804dfef36088e060a97fced346dd8c7a33dce9f',
  },
  'hismart-us': {
    region: 'us', prefix: 'App1', extra: 'Lg',
    secret: 'd62b1fb062091947878ca6add0f879f59333af70',
  },
};

const SERVERS = {
  eu: { users: 'user-field-eu.aylanetworks.com', devices: 'ads-eu.aylanetworks.com' },
  us: { users: 'user-field.aylanetworks.com', devices: 'ads-field.aylanetworks.com' },
};

async function discoverDevices({ app, email, password }) {
  const mapping = APPS[app];
  if (!mapping) throw publicError('Choose a supported Hisense app and region.');
  if (!email || !password) throw publicError('Enter the Hisense account email and password.');
  const servers = SERVERS[mapping.region];
  const appId = `${mapping.prefix}-${mapping.extra}-id`;
  const appSecret = `${mapping.prefix}-${Buffer.from(mapping.secret, 'hex').toString('base64url')}`;
  let token = '';
  try {
    const signedIn = await requestJson(`https://${servers.users}/users/sign_in.json`, {
      method: 'POST',
      headers: {
        Authorization: 'none',
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 9.0; SM-G850F Build/LRX22G)',
      },
      body: {
        user: {
          email,
          password,
          application: { app_id: appId, app_secret: appSecret },
        },
      },
    });
    token = signedIn.access_token;
    if (typeof token !== 'string' || !token) throw publicError('Hisense sign-in response did not include an access token.');

    const headers = {
      Authorization: `auth_token ${token}`,
      Accept: 'application/json',
      'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 9.0; SM-G850F Build/LRX22G)',
    };
    const response = await requestJson(`https://${servers.devices}/apiv1/devices.json`, { headers });
    const rows = Array.isArray(response) ? response : [];
    const devices = [];
    for (const row of rows) {
      const device = row && row.device;
      if (!device || !device.dsn) continue;
      const address = String(device.lan_ip || '');
      const macAddress = normalizeMac(device.mac || '');

      const lan = await requestJson(
        `https://${servers.devices}/apiv1/dsns/${encodeURIComponent(device.dsn)}/lan.json`,
        { headers },
      );
      const lanip = lan && lan.lanip;
      if (!address || !isIPv4(address) || !lanip || !lanip.lanip_key ||
          !Number.isInteger(Number(lanip.lanip_key_id)) || Number(lanip.lanip_key_id) < 1 || !macAddress) continue;

      devices.push({
        name: String(device.product_name || device.dsn),
        address,
        macAddress,
        lanKey: String(lanip.lanip_key),
        lanKeyId: Number(lanip.lanip_key_id),
        model: String(device.oem_model || device.model || ''),
        firmwareRevision: String(device.sw_version || ''),
        manufacturer: 'Hisense',
      });
    }

    return { devices };
  } finally {
    // The cloud token and password are used only for this discovery request.
    token = '';
  }
}

function requestJson(url, options = {}) {
  const requestUrl = new URL(url);
  const body = options.body === undefined ? null : Buffer.from(JSON.stringify(options.body));
  return new Promise((resolve, reject) => {
    const req = https.request(requestUrl, {
      method: options.method || 'GET',
      headers: {
        ...options.headers,
        ...(body ? { 'Content-Length': body.length } : {}),
      },
      timeout: 15000,
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) {
          req.destroy(publicError('Hisense returned an unexpectedly large response.'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (res.statusCode === 401 || res.statusCode === 403) {
          reject(publicError(`Ayla rejected sign-in (HTTP ${res.statusCode}). Confirm the selected app region and account details.`));
          return;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(publicError(`Hisense cloud request failed (HTTP ${res.statusCode || 'unknown'}).`));
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(publicError('Hisense returned an unreadable response.'));
        }
      });
    });
    req.on('timeout', () => req.destroy(publicError('Hisense cloud request timed out.')));
    req.on('error', (error) => reject(error.publicMessage ? error : publicError('Could not reach the Hisense cloud service.')));
    if (body) req.write(body);
    req.end();
  });
}

function normalizeMac(value) {
  const normalized = String(value || '').replace(/[^a-f0-9]/gi, '').toLowerCase();
  return /^[a-f0-9]{12}$/.test(normalized) ? normalized : '';
}

function publicError(message) {
  const error = new Error(message);
  error.publicMessage = message;
  return error;
}

module.exports = { APPS, discoverDevices, normalizeMac };
