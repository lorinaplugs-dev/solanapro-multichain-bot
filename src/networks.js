'use strict';

const DEFAULT_ADMIN_IDS = ['7689513854', '6484892531'];

const NETWORKS = {
  solana: {
    id: 'solana', code: 'sol', name: 'Solana', emoji: '🟣', family: 'solana',
    native: 'SOL', nativeDecimals: 9,
    defaultRpc: 'https://api.mainnet-beta.solana.com', rpcEnv: 'SOLANA_RPC_URL',
    dexChainId: 'solana', explorer: 'https://solscan.io',
    wrappedNative: 'So11111111111111111111111111111111111111112',
    buyPresets: [0.1, 0.25, 0.5, 1, 2],
    priority: { standard: '0.0001 SOL', fast: '0.001 SOL', turbo: '0.005 SOL' },
  },
  ethereum: {
    id: 'ethereum', code: 'eth', name: 'Ethereum', emoji: '🔷', family: 'evm', evmChainId: 1,
    native: 'ETH', nativeDecimals: 18,
    defaultRpc: 'https://ethereum-rpc.publicnode.com', rpcEnv: 'ETH_RPC_URL',
    dexChainId: 'ethereum', explorer: 'https://etherscan.io',
    wrappedNative: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    buyPresets: [0.01, 0.05, 0.1, 0.25, 0.5],
    priority: { standard: 'base fee x1.0', fast: 'base fee x1.25', turbo: 'base fee x1.5' },
  },
  base: {
    id: 'base', code: 'base', name: 'Base', emoji: '🔵', family: 'evm', evmChainId: 8453,
    native: 'ETH', nativeDecimals: 18,
    defaultRpc: 'https://base-rpc.publicnode.com', rpcEnv: 'BASE_RPC_URL',
    dexChainId: 'base', explorer: 'https://basescan.org',
    wrappedNative: '0x4200000000000000000000000000000000000006',
    buyPresets: [0.01, 0.05, 0.1, 0.25, 0.5],
    priority: { standard: 'base fee x1.0', fast: 'base fee x1.25', turbo: 'base fee x1.5' },
  },
  bsc: {
    id: 'bsc', code: 'bsc', name: 'BNB Smart Chain', emoji: '🟡', family: 'evm', evmChainId: 56,
    native: 'BNB', nativeDecimals: 18,
    defaultRpc: 'https://bsc-rpc.publicnode.com', rpcEnv: 'BSC_RPC_URL',
    dexChainId: 'bsc', explorer: 'https://bscscan.com',
    wrappedNative: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
    buyPresets: [0.05, 0.1, 0.25, 0.5, 1],
    priority: { standard: '3 gwei', fast: '5 gwei', turbo: '8 gwei' },
  },
};

const NETWORK_IDS = Object.keys(NETWORKS);
const PRIORITY_LEVELS = ['standard', 'fast', 'turbo'];

function getNetwork(id) {
  const n = NETWORKS[id];
  if (!n) throw new Error('Unknown network: ' + id);
  return n;
}
function isNetworkId(id) { return Object.prototype.hasOwnProperty.call(NETWORKS, id); }
function getNetworkByCode(code) { return Object.values(NETWORKS).find((n) => n.code === code) || null; }
function getNetworkByDexChain(dexChainId) { return Object.values(NETWORKS).find((n) => n.dexChainId === dexChainId) || null; }
function listNetworks() { return NETWORK_IDS.map((id) => NETWORKS[id]); }
function evmNetworks() { return listNetworks().filter((n) => n.family === 'evm'); }

/** RPC URL for a network, honouring env overrides (SOLANA_RPC_URL, ETH_RPC_URL, BASE_RPC_URL, BSC_RPC_URL). */
function getRpcUrl(id, env = process.env) {
  const n = getNetwork(id);
  const override = env[n.rpcEnv];
  return override && String(override).trim() ? String(override).trim() : n.defaultRpc;
}

function explorerAddressUrl(id, address) {
  const n = getNetwork(id);
  return n.explorer + (n.family === 'solana' ? '/account/' : '/address/') + address;
}
function explorerTokenUrl(id, address) { return getNetwork(id).explorer + '/token/' + address; }
function dexscreenerUrl(id, pairOrToken) { return 'https://dexscreener.com/' + getNetwork(id).dexChainId + '/' + pairOrToken; }

/** Default admins merged with ADMIN_CHAT_IDS (comma/space separated) and ADMIN_ID. */
function getAdminIds(env = process.env) {
  const out = new Set(DEFAULT_ADMIN_IDS);
  const extra = [env.ADMIN_CHAT_IDS, env.ADMIN_ID].filter(Boolean).join(',');
  for (const part of extra.split(/[\s,;]+/)) {
    if (/^-?\d+$/.test(part)) out.add(part);
  }
  return [...out];
}

module.exports = {
  NETWORKS, NETWORK_IDS, PRIORITY_LEVELS, DEFAULT_ADMIN_IDS,
  getNetwork, isNetworkId, getNetworkByCode, getNetworkByDexChain, listNetworks, evmNetworks,
  getRpcUrl, explorerAddressUrl, explorerTokenUrl, dexscreenerUrl, getAdminIds,
};
