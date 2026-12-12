'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../src/networks');

test('four supported networks with the specified config', () => {
  assert.deepEqual(N.NETWORK_IDS, ['solana', 'ethereum', 'base', 'bsc']);
  const expect = {
    solana: ['🟣', 'SOL', 'https://api.mainnet-beta.solana.com', 'solana', 'https://solscan.io'],
    ethereum: ['🔷', 'ETH', 'https://ethereum-rpc.publicnode.com', 'ethereum', 'https://etherscan.io'],
    base: ['🔵', 'ETH', 'https://base-rpc.publicnode.com', 'base', 'https://basescan.org'],
    bsc: ['🟡', 'BNB', 'https://bsc-rpc.publicnode.com', 'bsc', 'https://bscscan.com'],
  };
  for (const [id, [emoji, native, rpc, dex, explorer]] of Object.entries(expect)) {
    const n = N.getNetwork(id);
    assert.equal(n.emoji, emoji); assert.equal(n.native, native); assert.equal(n.defaultRpc, rpc);
    assert.equal(n.dexChainId, dex); assert.equal(n.explorer, explorer);
  }
  assert.equal(N.getNetwork('bsc').name, 'BNB Smart Chain');
});

test('families: Solana vs EVM, with chain ids', () => {
  assert.equal(N.getNetwork('solana').family, 'solana');
  assert.deepEqual(N.evmNetworks().map((n) => [n.id, n.evmChainId]), [['ethereum', 1], ['base', 8453], ['bsc', 56]]);
});

test('RPC defaults and env overrides', () => {
  assert.equal(N.getRpcUrl('solana', {}), 'https://api.mainnet-beta.solana.com');
  assert.equal(N.getRpcUrl('solana', { SOLANA_RPC_URL: 'https://sol.example' }), 'https://sol.example');
  assert.equal(N.getRpcUrl('ethereum', { ETH_RPC_URL: ' https://eth.example ' }), 'https://eth.example');
  assert.equal(N.getRpcUrl('base', { BASE_RPC_URL: 'https://base.example' }), 'https://base.example');
  assert.equal(N.getRpcUrl('bsc', { BSC_RPC_URL: 'https://bsc.example' }), 'https://bsc.example');
  assert.equal(N.getRpcUrl('bsc', { BSC_RPC_URL: '   ' }), 'https://bsc-rpc.publicnode.com');
});

test('lookup helpers and explorer links', () => {
  assert.throws(() => N.getNetwork('dogechain'), /Unknown network/);
  assert.equal(N.isNetworkId('base'), true);
  assert.equal(N.isNetworkId('toString'), false);
  assert.equal(N.getNetworkByCode('eth').id, 'ethereum');
  assert.equal(N.getNetworkByDexChain('bsc').id, 'bsc');
  assert.equal(N.explorerTokenUrl('base', '0xabc'), 'https://basescan.org/token/0xabc');
  assert.equal(N.explorerAddressUrl('solana', 'ADDR'), 'https://solscan.io/account/ADDR');
  assert.equal(N.explorerAddressUrl('bsc', '0xabc'), 'https://bscscan.com/address/0xabc');
});

test('admin ids: defaults merged with ADMIN_CHAT_IDS and ADMIN_ID', () => {
  assert.deepEqual(N.getAdminIds({}), ['7689513854', '6484892531']);
  const ids = N.getAdminIds({ ADMIN_CHAT_IDS: '111, 222 7689513854', ADMIN_ID: '333' });
  assert.deepEqual(ids.sort(), ['111', '222', '333', '6484892531', '7689513854'].sort());
  assert.deepEqual(N.getAdminIds({ ADMIN_ID: 'not-a-number' }), ['7689513854', '6484892531']);
});
