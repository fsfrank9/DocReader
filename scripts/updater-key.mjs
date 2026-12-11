// Turns the LEAF_UPDATER_SECRET repository secret (any long random string) into the
// update signing key pair, the same pair every time. Prints one key to stdout:
//   node scripts/updater-key.mjs public   -> public key, built into the apps
//   node scripts/updater-key.mjs private  -> private key, for `tauri build` to sign with
// The output is in the format `tauri signer generate` writes. Never echo the private key.
import { createHmac, createPrivateKey, createPublicKey, scryptSync } from 'node:crypto';

const secret = (process.env.LEAF_UPDATER_SECRET ?? '').trim();
const which = process.argv[2];
if (secret.length < 32) fail('LEAF_UPDATER_SECRET must be at least 32 characters.');
if (which !== 'public' && which !== 'private') fail('Say "public" or "private".');

const derive = (label) => createHmac('sha256', secret).update(label).digest();
const seed = derive('leaf-updater ed25519 v1');
const keyId = derive('leaf-updater key id v1').subarray(0, 8);

// An Ed25519 private key is its 32-byte seed; wrap it so Node can read it.
const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
const publicKey = Buffer.from(
  createPublicKey(createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })).export({ format: 'jwk' }).x,
  'base64url',
);

const ed = Buffer.from('Ed');
const box = (comment, bytes) =>
  Buffer.from(`untrusted comment: ${comment}\n${bytes.toString('base64')}\n`).toString('base64');

if (which === 'public') {
  const id = Buffer.from(keyId).reverse().toString('hex').toUpperCase();
  process.stdout.write(box(`minisign public key: ${id}`, Buffer.concat([ed, keyId, publicKey])));
} else {
  // minisign secret key, locked with an empty password (what `tauri build` assumes when no
  // password is set): algorithm, scrypt, BLAKE2b checksum, salt, scrypt limits, then the
  // key id, secret key (seed + public key) and checksum, XORed with the scrypt stream.
  const secretKey = Buffer.concat([seed, publicKey]);
  const checksum = blake2b256(Buffer.concat([ed, keyId, secretKey]));
  const salt = derive('leaf-updater salt v1');
  // Tauri's own defaults: opslimit 2^20 and memlimit 2^25 are scrypt N=2^15, r=8, p=1.
  const limits = Buffer.alloc(16);
  limits.writeBigUInt64LE(1n << 20n, 0);
  limits.writeBigUInt64LE(1n << 25n, 8);
  const plain = Buffer.concat([keyId, secretKey, checksum]);
  const stream = scryptSync('', salt, plain.length, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const locked = Buffer.from(plain.map((byte, i) => byte ^ stream[i]));
  const bytes = Buffer.concat([ed, Buffer.from('Sc'), Buffer.from('B2'), salt, limits, locked]);
  process.stdout.write(box('rsign encrypted secret key', bytes));
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

// BLAKE2b with a 32-byte digest (RFC 7693). Node only ships the 64-byte variant.
function blake2b256(input) {
  const IV = [
    0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
    0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
  ];
  const SIGMA = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
    [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
    [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
    [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
    [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
  ];
  const MASK = (1n << 64n) - 1n;
  const rotr = (x, n) => ((x >> n) | (x << (64n - n))) & MASK;
  const h = [...IV];
  h[0] ^= 0x01010000n ^ 32n;
  const blocks = Math.max(1, Math.ceil(input.length / 128));
  for (let b = 0; b < blocks; b++) {
    const block = Buffer.alloc(128);
    input.copy(block, 0, b * 128, Math.min(input.length, (b + 1) * 128));
    const m = Array.from({ length: 16 }, (_, i) => block.readBigUInt64LE(i * 8));
    const last = b === blocks - 1;
    const v = [...h, ...IV];
    v[12] ^= BigInt(last ? input.length : (b + 1) * 128);
    if (last) v[14] ^= MASK;
    const g = (a, b2, c, d, x, y) => {
      v[a] = (v[a] + v[b2] + x) & MASK; v[d] = rotr(v[d] ^ v[a], 32n);
      v[c] = (v[c] + v[d]) & MASK; v[b2] = rotr(v[b2] ^ v[c], 24n);
      v[a] = (v[a] + v[b2] + y) & MASK; v[d] = rotr(v[d] ^ v[a], 16n);
      v[c] = (v[c] + v[d]) & MASK; v[b2] = rotr(v[b2] ^ v[c], 63n);
    };
    for (let r = 0; r < 12; r++) {
      const s = SIGMA[r % 10];
      g(0, 4, 8, 12, m[s[0]], m[s[1]]); g(1, 5, 9, 13, m[s[2]], m[s[3]]);
      g(2, 6, 10, 14, m[s[4]], m[s[5]]); g(3, 7, 11, 15, m[s[6]], m[s[7]]);
      g(0, 5, 10, 15, m[s[8]], m[s[9]]); g(1, 6, 11, 12, m[s[10]], m[s[11]]);
      g(2, 7, 8, 13, m[s[12]], m[s[13]]); g(3, 4, 9, 14, m[s[14]], m[s[15]]);
    }
    for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  }
  const out = Buffer.alloc(64);
  h.forEach((x, i) => out.writeBigUInt64LE(x, i * 8));
  return out.subarray(0, 32);
}
