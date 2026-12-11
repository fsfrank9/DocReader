// Turns the LEAF_UPDATER_SECRET repository secret into the key that signs the Android app, the
// same key every time, and writes it into a folder for apksigner:
//   node scripts/android-key.mjs <folder>   -> <folder>/leaf.pk8 and <folder>/leaf.x509.der
// Android only installs an update signed with the same key as the installed app, so this key
// must never change: changing LEAF_UPDATER_SECRET means reinstalling the Android app.
import { createHmac, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const secret = (process.env.LEAF_UPDATER_SECRET ?? '').trim();
const folder = process.argv[2];
if (secret.length < 32) fail('LEAF_UPDATER_SECRET must be at least 32 characters.');
if (!folder) fail('Say which folder to write the key to.');

// A stream of bytes made from the secret (HMAC-SHA256 in counter mode), one per label.
function stream(label) {
  let counter = 0;
  return (length) => {
    const chunks = [];
    for (let size = 0; size < length; size += 32) {
      chunks.push(createHmac('sha256', secret).update(`${label} ${counter++}`).digest());
    }
    return Buffer.concat(chunks).subarray(0, length);
  };
}

const toBig = (bytes) => BigInt(`0x${bytes.toString('hex')}`);
const toBytes = (value) => {
  const hex = value.toString(16);
  return Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex');
};
const power = (base, exponent, modulus) => {
  let result = 1n;
  base %= modulus;
  for (; exponent > 0n; exponent >>= 1n) {
    if (exponent & 1n) result = (result * base) % modulus;
    base = (base * base) % modulus;
  }
  return result;
};
const inverse = (a, m) => {
  let [x, y, r, s] = [m, a % m, 0n, 1n];
  while (y) { const q = x / y; [x, y] = [y, x - q * y]; [r, s] = [s, r - q * s]; }
  return ((r % m) + m) % m;
};

const SMALL = [];
for (let n = 3; SMALL.length < 300; n += 2) if (SMALL.every((p) => n % p)) SMALL.push(n);

// Miller-Rabin with 40 rounds, the bases drawn from the same secret stream.
function isPrime(n, random) {
  for (const p of SMALL) if (n % BigInt(p) === 0n) return n === BigInt(p);
  let d = n - 1n;
  let s = 0;
  while (!(d & 1n)) { d >>= 1n; s++; }
  for (let round = 0; round < 40; round++) {
    const a = 2n + (toBig(random(136)) % (n - 3n));
    let x = power(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    let composite = true;
    for (let i = 1; i < s && composite; i++) {
      x = (x * x) % n;
      if (x === n - 1n) composite = false;
    }
    if (composite) return false;
  }
  return true;
}

const e = 65537n;
function prime(label) {
  const random = stream(label);
  // 1024 bits with the top two set (so the product has 2048) and odd, then the next prime.
  let candidate = toBig(random(128)) | (3n << 1022n) | 1n;
  while (!isPrime(candidate, random) || candidate % e === 1n) candidate += 2n;
  return candidate;
}

let p = prime('leaf-android rsa p v1');
let q = prime('leaf-android rsa q v1');
if (p < q) [p, q] = [q, p];
const n = p * q;
const d = inverse(e, (p - 1n) * (q - 1n));
const b64 = (value) => toBytes(value).toString('base64url');
const key = createPrivateKey({
  format: 'jwk',
  key: {
    kty: 'RSA', n: b64(n), e: b64(e), d: b64(d), p: b64(p), q: b64(q),
    dp: b64(d % (p - 1n)), dq: b64(d % (q - 1n)), qi: b64(inverse(q, p)),
  },
});

// A self-signed certificate with fixed contents, so its bytes are the same on every run.
const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const length = body.length < 128 ? Buffer.from([body.length])
    : Buffer.concat([Buffer.from([0x80 | toBytes(BigInt(body.length)).length]), toBytes(BigInt(body.length))]);
  return Buffer.concat([Buffer.from([tag]), length, body]);
};
const sequence = (...parts) => tlv(0x30, ...parts);
const oid = (hex) => tlv(0x06, Buffer.from(hex, 'hex'));
const sha256WithRsa = sequence(oid('2a864886f70d01010b'), tlv(0x05));
const name = sequence(
  tlv(0x31, sequence(oid('550403'), tlv(0x0c, Buffer.from('纸间 Leaf')))), // common name
  tlv(0x31, sequence(oid('55040a'), tlv(0x0c, Buffer.from('fsfrank9')))), // organization
);
const tbs = sequence(
  tlv(0xa0, tlv(0x02, Buffer.from([2]))), // version 3
  tlv(0x02, Buffer.from([1])), // serial number
  sha256WithRsa,
  name,
  sequence(tlv(0x17, Buffer.from('260101000000Z')), tlv(0x18, Buffer.from('20991231235959Z'))),
  name,
  createPublicKey(key).export({ type: 'spki', format: 'der' }),
);
const signature = sign('sha256', tbs, key);
const certificate = sequence(tbs, sha256WithRsa, tlv(0x03, Buffer.from([0]), signature));

mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'leaf.pk8'), key.export({ type: 'pkcs8', format: 'der' }), { mode: 0o600 });
writeFileSync(join(folder, 'leaf.x509.der'), certificate);

function fail(message) {
  console.error(message);
  process.exit(1);
}
