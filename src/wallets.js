'use strict';

const { Keypair, PublicKey, Connection, LAMPORTS_PER_SOL } = require('@solana/web3.js');
const bs58 = require('bs58');
const { ethers } = require('ethers');
const { getNetwork, getRpcUrl } = require('./networks');

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** Wallet "families": one Solana keypair, one EVM key shared by Ethereum, Base and BSC. */
function familyOf(networkId) { return getNetwork(networkId).family; }

function isSolanaAddress(value) {
  const s = String(value || '').trim();
  if (!BASE58_RE.test(s)) return false;
  try { return bs58.decode(s).length === 32; } catch { return false; }
}

function isEvmAddress(value) {
  const s = String(value || '').trim();
  return EVM_ADDRESS_RE.test(s) && ethers.isAddress(s);
}

/** 'solana' | 'evm' | null */
function detectAddressType(value) {
  if (isEvmAddress(value)) return 'evm';
  if (isSolanaAddress(value)) return 'solana';
  return null;
}

function isValidAddressFor(networkId, value) {
  return detectAddressType(value) === familyOf(networkId);
}

/** Normalised token key: EVM addresses lowercase, Solana unchanged. */
function normalizeAddress(value) {
  const s = String(value || '').trim();
  return isEvmAddress(s) ? s.toLowerCase() : s;
}

function generateSolanaWallet() {
  const kp = Keypair.generate();
  return { family: 'solana', address: kp.publicKey.toBase58(), secret: bs58.encode(kp.secretKey) };
}

/** Accepts a base58 secret key (64 bytes), a 32-byte base58 seed, or a Solana CLI JSON byte array. */
function importSolanaKey(input) {
  const raw = String(input || '').trim();
  try {
    let bytes;
    if (raw.startsWith('[')) bytes = Uint8Array.from(JSON.parse(raw));
    else bytes = bs58.decode(raw);
    const kp = bytes.length === 64 ? Keypair.fromSecretKey(bytes) : bytes.length === 32 ? Keypair.fromSeed(bytes) : null;
    if (!kp) throw new Error('bad length');
    return { family: 'solana', address: kp.publicKey.toBase58(), secret: bs58.encode(kp.secretKey) };
  } catch {
    throw new Error('Invalid Solana private key. Send the base58 secret key (or a 64-number JSON array).');
  }
}

function generateEvmWallet() {
  const w = ethers.Wallet.createRandom();
  return { family: 'evm', address: w.address, secret: w.privateKey };
}

function importEvmKey(input) {
  const raw = String(input || '').trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(raw)) throw new Error('Invalid EVM private key. Send 64 hex characters (optionally prefixed with 0x).');
  try {
    const w = new ethers.Wallet(raw.startsWith('0x') ? raw : '0x' + raw);
    return { family: 'evm', address: w.address, secret: w.privateKey };
  } catch {
    throw new Error('Invalid EVM private key.');
  }
}

function generateWallet(family) {
  if (family === 'solana') return generateSolanaWallet();
  if (family === 'evm') return generateEvmWallet();
  throw new Error('Unknown wallet family: ' + family);
}

function importWallet(family, input) {
  if (family === 'solana') return importSolanaKey(input);
  if (family === 'evm') return importEvmKey(input);
  throw new Error('Unknown wallet family: ' + family);
}

function withTimeout(promise, ms, label) {
  let t;
  const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label + ' timed out')), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

/**
 * Live native-balance lookups. Solana uses @solana/web3.js, EVM networks use ethers v6.
 * Pass connectionFactory / providerFactory to inject fakes in tests.
 */
function createWalletService({ env = process.env, connectionFactory, providerFactory, timeoutMs = 8000 } = {}) {
  const connections = new Map();
  const providers = new Map();

  function connection(url) {
    if (!connections.has(url)) connections.set(url, connectionFactory ? connectionFactory(url) : new Connection(url, 'confirmed'));
    return connections.get(url);
  }
  function provider(networkId, url) {
    const key = networkId + '|' + url;
    if (!providers.has(key)) {
      providers.set(key, providerFactory ? providerFactory(url, networkId)
        : new ethers.JsonRpcProvider(url, getNetwork(networkId).evmChainId, { staticNetwork: true, batchMaxCount: 1 }));
    }
    return providers.get(key);
  }

  /** @returns {Promise<{networkId:string,address:string,balance:number,symbol:string}>} */
  async function getBalance(networkId, address) {
    const net = getNetwork(networkId);
    if (!isValidAddressFor(networkId, address)) throw new Error('Invalid ' + net.name + ' address');
    const url = getRpcUrl(networkId, env);
    let balance;
    if (net.family === 'solana') {
      const lamports = await withTimeout(connection(url).getBalance(new PublicKey(address)), timeoutMs, net.name + ' RPC');
      balance = Number(lamports) / LAMPORTS_PER_SOL;
    } else {
      const wei = await withTimeout(provider(networkId, url).getBalance(address), timeoutMs, net.name + ' RPC');
      balance = Number(ethers.formatEther(wei));
    }
    return { networkId, address, balance, symbol: net.native };
  }

  /** Never throws: returns {balance:null,error} when the RPC is unreachable. */
  async function tryGetBalance(networkId, address) {
    try { return await getBalance(networkId, address); }
    catch (err) { return { networkId, address, balance: null, symbol: getNetwork(networkId).native, error: err.message }; }
  }

  return { getBalance, tryGetBalance, getRpcUrl: (id) => getRpcUrl(id, env) };
}

module.exports = {
  familyOf, isSolanaAddress, isEvmAddress, detectAddressType, isValidAddressFor, normalizeAddress,
  generateSolanaWallet, importSolanaKey, generateEvmWallet, importEvmKey, generateWallet, importWallet,
  createWalletService,
};
