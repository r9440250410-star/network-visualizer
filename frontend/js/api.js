const API = {
  baseUrl: '',

  async getRegions() {
    const res = await fetch(`${this.baseUrl}/api/regions`);
    return await res.json();
  },

  async getAuthStatus() {
    const res = await fetch(`${this.baseUrl}/api/auth/status`);
    return await res.json();
  },

  async inspectKey(privateKey, passphrase = null) {
    const res = await fetch(`${this.baseUrl}/api/auth/inspect-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ private_key: privateKey, passphrase: passphrase })
    });
    return await res.json();
  },

  async testAuth(creds) {
    const res = await fetch(`${this.baseUrl}/api/auth/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(creds)
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || 'Authentication failed');
    }
    return data;
  },

  async saveAuth(creds) {
    const res = await fetch(`${this.baseUrl}/api/auth/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(creds)
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || 'Failed to save credentials');
    }
    return data;
  },

  async removeAuth() {
    const res = await fetch(`${this.baseUrl}/api/auth/remove`, {
      method: 'DELETE'
    });
    return await res.json();
  },

  async discoverNetwork(compartmentId = null, region = null) {
    const res = await fetch(`${this.baseUrl}/api/discover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        compartment_id: compartmentId,
        region: region
      })
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || 'Network discovery failed');
    }
    return data;
  },

  async getCachedTopology() {
    const res = await fetch(`${this.baseUrl}/api/topology`);
    return await res.json();
  },

  async getState() {
    const res = await fetch(`${this.baseUrl}/api/state`);
    return await res.json();
  },

  async saveState(stateUpdate) {
    const res = await fetch(`${this.baseUrl}/api/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stateUpdate)
    });
    return await res.json();
  },

  async diagnoseLbBackend(payload) {
    const res = await fetch(`${this.baseUrl}/api/lb/backend-diagnose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || 'Backend diagnosis failed');
    }
    return data;
  },

  async getScanProgress() {
    const res = await fetch(`${this.baseUrl}/api/scan/progress`);
    return await res.json();
  },

  async traceFlow(traceData) {
    const res = await fetch(`${this.baseUrl}/api/network/trace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(traceData)
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || 'Network flow trace failed');
    }
    return data;
  }
};
