'use strict';

const crypto = require('node:crypto');

function hmac(key, message) {
  return crypto.createHmac('sha256', key).update(message).digest();
}

function derive(lanKey, message, suffix) {
  const input = Buffer.concat([message, Buffer.from(suffix)]);
  const first = hmac(lanKey, input);
  return hmac(lanKey, Buffer.concat([first, input]));
}

class AylaCrypto {
  constructor(lanKey, random1, random2, time1, time2) {
    const appMessage = Buffer.from(random1 + random2 + String(time1) + String(time2));
    const deviceMessage = Buffer.from(random2 + random1 + String(time2) + String(time1));
    this.app = this.context(lanKey, appMessage);
    this.device = this.context(lanKey, deviceMessage);
  }

  context(lanKey, message) {
    const key = derive(lanKey, message, '1');
    const iv = derive(lanKey, message, '2').subarray(0, 16);
    return {
      signKey: derive(lanKey, message, '0'),
      cipher: crypto.createCipheriv('aes-256-cbc', key, iv).setAutoPadding(false),
      decipher: crypto.createDecipheriv('aes-256-cbc', key, iv).setAutoPadding(false),
    };
  }

  encode(value) {
    const context = this.app;
    const plain = Buffer.from(JSON.stringify(value), 'utf8');
    const paddedLength = Math.ceil(plain.length / 16) * 16;
    const padded = Buffer.alloc(paddedLength);
    plain.copy(padded);
    return {
      enc: context.cipher.update(padded).toString('base64'),
      sign: hmac(context.signKey, plain).toString('base64'),
    };
  }

  decode(envelope) {
    if (!envelope || typeof envelope.enc !== 'string' || typeof envelope.sign !== 'string') {
      throw new Error('Malformed Ayla message envelope.');
    }
    const encrypted = Buffer.from(envelope.enc, 'base64');
    const signature = Buffer.from(envelope.sign, 'base64');
    if (!encrypted.length || encrypted.length % 16 || signature.length !== 32) {
      throw new Error('Malformed Ayla message envelope.');
    }
    const padded = this.device.decipher.update(encrypted);
    let end = padded.length;
    while (end > 0 && padded[end - 1] === 0) end -= 1;
    const plain = padded.subarray(0, end);
    const expected = hmac(this.device.signKey, plain);
    if (!crypto.timingSafeEqual(expected, signature)) {
      throw new Error('Ayla message signature did not match.');
    }
    return JSON.parse(plain.toString('utf8'));
  }

  static newRandom() {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let value = '';
    for (let index = 0; index < 16; index += 1) {
      value += alphabet[crypto.randomInt(alphabet.length)];
    }
    return value;
  }

  static newId() {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let value = '';
    for (let index = 0; index < 8; index += 1) {
      value += alphabet[crypto.randomInt(alphabet.length)];
    }
    return value;
  }
}

module.exports = { AylaCrypto };
