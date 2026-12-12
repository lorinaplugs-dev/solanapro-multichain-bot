'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const bs58 = require('bs58');
const { Keypair } = require('@solana/web3.js');
const { ethers } = require('ethers');
const W = require('../src/wallets');
const { SOL_MINT, PEPE } = require('./helpers');

test('Solana wallet generation produces a valid keypair', () => {
  const w = W.generateSolanaWallet();
  assert.equal(w.family, 'solana');
  assert.ok(W.isSolanaAddress(w.address));
  const kp = Keypair.fromSecretKey(bs58.decode(w.secret));
  assert.equal(kp.publicKey.toBase58(), w.address);
  assert.notEqual(W.generateSolanaWallet().address, w.address);
});

test('Solana import: base58 secret, JSON array, 32-byte seed; rejects junk', () => {
  const kp = Keypair.generate();
  const b58 = bs58.encode(kp.secretKey);
  assert.equal(W.importSolanaKey(b58).address, kp.publicKey.toBase58());
  assert.equal(W.importSolanaKey(JSON.stringify([...kp.secretKey])).address, kp.publicKey.toBase58());
  assert.equal(W.importSolanaKey(bs58.encode(kp.secretKey.slice(0, 32))).address, kp.publicKey.toBase58());
  assert.equal(W.importSolanaKey('  ' + b58 + '\n').address, kp.publicKey.toBase58());
  for (const bad of ['', 'hello', '0x' + 'a'.repeat(64), '[1,2,3]', bs58.encode(Buffer.alloc(10))]) {
    assert.throws(() => W.importSolanaKey(bad), /Invalid Solana private key/);
  }
});

test('EVM wallet generation and import', () => {
  const w = W.generateEvmWallet();
  assert.equal(w.family, 'evm');
  assert.ok(W.isEvmAddress(w.address));
  assert.equal(new ethers.Wallet(w.secret).address, w.address);
  const again = W.importEvmKey(w.secret);
  assert.equal(again.address, w.address);
  assert.equal(W.importEvmKey(w.secret.slice(2)).address, w.address); // without 0x
  for (const bad of ['', 'xyz', '0x1234', '0x' + 'g'.repeat(64)]) assert.throws(() => W.importEvmKey(bad), /Invalid EVM private key/);
});

test('address validation and chain-family detection', () => {
  assert.equal(W.detectAddressType(SOL_MINT), 'solana');
  assert.equal(W.detectAddressType(PEPE), 'evm');
  assert.equal(W.detectAddressType(PEPE.toLowerCase()), 'evm');
  assert.equal(W.detectAddressType('0x' + 'a'.repeat(39)), null);
  assert.equal(W.detectAddressType('hello world'), null);
  assert.equal(W.detectAddressType(''), null);
  assert.equal(W.detectAddressType(undefined), null);
  // mixed-case with a broken checksum is rejected
  assert.equal(W.isEvmAddress('0x6982508145454Ce325dDbE47a25d4ec3d2311934'.replace('Ce', 'cE')), false);
  assert.equal(W.isSolanaAddress('0OIl' + 'a'.repeat(30)), false); // invalid base58 chars
  assert.equal(W.isSolanaAddress('1'.repeat(31)), false); // wrong length
});

test('isValidAddressFor ties address type to the network family', () => {
  assert.equal(W.isValidAddressFor('solana', SOL_MINT), true);
  assert.equal(W.isValidAddressFor('solana', PEPE), false);
  for (const n of ['ethereum', 'base', 'bsc']) {
    assert.equal(W.isValidAddressFor(n, PEPE), true);
    assert.equal(W.isValidAddressFor(n, SOL_MINT), false);
  }
  assert.equal(W.normalizeAddress(PEPE), PEPE.toLowerCase());
  assert.equal(W.normalizeAddress(SOL_MINT), SOL_MINT);
});

test('generateWallet / importWallet dispatch by family', () => {
  assert.equal(W.generateWallet('solana').family, 'solana');
  assert.equal(W.generateWallet('evm').family, 'evm');
  assert.throws(() => W.generateWallet('btc'), /Unknown wallet family/);
  assert.throws(() => W.importWallet('btc', 'x'), /Unknown wallet family/);
});

test('live balance lookups use the right client per chain (injected RPC fakes)', async () => {
  const seen = [];
  const svc = W.createWalletService({
    env: { BASE_RPC_URL: 'https://my-base-rpc' },
    connectionFactory: (url) => ({ getBalance: async (pk) => { seen.push(['sol', url, pk.toBase58()]); return 2_500_000_000; } }),
    providerFactory: (url, id) => ({ getBalance: async (addr) => { seen.push([id, url, addr]); return 1_500_000_000_000_000_000n; } }),
  });
  const sol = W.generateSolanaWallet(); const evm = W.generateEvmWallet();
  const s = await svc.getBalance('solana', sol.address);
  assert.equal(s.balance, 2.5); assert.equal(s.symbol, 'SOL');
  const e = await svc.getBalance('ethereum', evm.address);
  assert.equal(e.balance, 1.5); assert.equal(e.symbol, 'ETH');
  assert.equal((await svc.getBalance('base', evm.address)).balance, 1.5);
  const b = await svc.getBalance('bsc', evm.address);
  assert.equal(b.symbol, 'BNB');
  assert.deepEqual(seen.map((x) => x.slice(0, 2)), [
    ['sol', 'https://api.mainnet-beta.solana.com'], ['ethereum', 'https://ethereum-rpc.publicnode.com'],
    ['base', 'https://my-base-rpc'], ['bsc', 'https://bsc-rpc.publicnode.com'],
  ]);
  await assert.rejects(() => svc.getBalance('solana', evm.address), /Invalid Solana address/);
  await assert.rejects(() => svc.getBalance('base', sol.address), /Invalid Base address/);
});

test('tryGetBalance never throws', async () => {
  const svc = W.createWalletService({ providerFactory: () => ({ getBalance: async () => { throw new Error('rpc down'); } }) });
  const r = await svc.tryGetBalance('base', W.generateEvmWallet().address);
  assert.equal(r.balance, null); assert.match(r.error, /rpc down/);
});

test('balance lookup times out instead of hanging', async () => {
  const svc = W.createWalletService({ timeoutMs: 20, providerFactory: () => ({ getBalance: () => new Promise(() => {}) }) });
  await assert.rejects(() => svc.getBalance('bsc', W.generateEvmWallet().address), /timed out/);
});
