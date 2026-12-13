// Minimal mock of an EIP-1193 wallet for local browser checks.
// It forwards every JSON-RPC call to a local Hardhat node and lets the test
// switch between the node's unlocked accounts.
window.__mockWallet = (() => {
  const RPC_URL = "http://127.0.0.1:8545";
  const listeners = {};
  let accounts = [];
  let accountIndex = 0;
  let chainId = "0xaa36a7";
  let rpcId = 0;
  const recent = [];
  window.__mockLog = recent;

  const emit = (event, value) => {
    (listeners[event] || []).forEach((handler) => {
      try { handler(value); } catch (_) { /* ignore */ }
    });
  };

  const rpc = async (method, params = []) => {
    if (method === "eth_chainId") return chainId;
    if (method === "net_version") return String(parseInt(chainId, 16));
    if (method === "eth_accounts" || method === "eth_requestAccounts") {
      if (accounts.length === 0) {
        const result = await forward("eth_accounts", []);
        accounts = result;
      }
      return accounts.length ? [accounts[accountIndex]] : [];
    }
    if (method === "wallet_switchEthereumChain") {
      const requested = params[0]?.chainId;
      if (requested && requested !== chainId) {
        const error = new Error("Unrecognized chain ID");
        error.code = 4902;
        throw error;
      }
      return null;
    }
    if (method === "wallet_addEthereumChain") return null;
    if (method === "wallet_requestPermissions") {
      return [{ parentCapability: "eth_accounts" }];
    }
    return forward(method, params);
  };

  const forward = async (method, params) => {
    const id = ++rpcId;
    const response = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params })
    });
    const payload = await response.json();
    recent.push({ id, method, params, error: payload.error || null });
    if (recent.length > 30) recent.shift();
    if (payload.error) {
      const error = new Error(payload.error.message || "RPC error");
      error.code = payload.error.code;
      error.data = payload.error.data;
      throw error;
    }
    return payload.result;
  };

  const provider = {
    isMetaMask: true,
    request(args) {
      return rpc(args.method, args.params || []);
    },
    on(event, handler) {
      (listeners[event] = listeners[event] || []).push(handler);
      return provider;
    },
    removeListener(event, handler) {
      listeners[event] = (listeners[event] || []).filter((item) => item !== handler);
      return provider;
    },
    async enable() {
      return rpc("eth_requestAccounts");
    }
  };

  window.ethereum = provider;

  return {
    provider,
    async loadAccounts() {
      accounts = await forward("eth_accounts", []);
      return accounts;
    },
    getAccounts() {
      return accounts.slice();
    },
    switchAccount(index) {
      accountIndex = index;
      emit("accountsChanged", accounts.length ? [accounts[index]] : []);
      return accounts[index];
    },
    disconnect() {
      emit("accountsChanged", []);
    },
    switchChain(next) {
      chainId = next;
      emit("chainChanged", chainId);
    }
  };
})();

window.__mockWallet.loadAccounts();
