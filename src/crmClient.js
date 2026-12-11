export class CrmClient {
  constructor({ apiBaseUrl, apiToken, fetchImpl = fetch }) {
    if (!apiToken) {
      throw new Error('CRM_API_TOKEN is required. Set it in .env or environment variables.');
    }
    this.apiBaseUrl = apiBaseUrl.replace(/\/+$/, '');
    this.apiToken = apiToken;
    this.fetchImpl = fetchImpl;
  }

  async request(method, path, body = undefined) {
    const url = `${this.apiBaseUrl}${path}`;
    const headers = {
      Authorization: `Bearer ${this.apiToken}`,
      Accept: 'application/json',
    };
    const init = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const res = await this.fetchImpl(url, init);
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }

    if (!res.ok) {
      const detail = json?.detail ? JSON.stringify(json.detail) : text;
      throw new Error(`CRM API ${method} ${path} failed (${res.status}): ${detail}`);
    }
    return json;
  }

  async getMe() {
    return this.request('GET', '/me');
  }

  async listAllAccounts() {
    const accounts = [];
    let page = 1;
    const pageSize = 50;
    while (true) {
      const res = await this.request('GET', `/accounts?page=${page}&page_size=${pageSize}`);
      const batch = res?.data || [];
      accounts.push(...batch);
      if (accounts.length >= (res?.total ?? 0) || batch.length === 0) break;
      page++;
    }
    return accounts;
  }

  async listAllContacts() {
    const contacts = [];
    let page = 1;
    const pageSize = 50;
    while (true) {
      const res = await this.request('GET', `/contacts?page=${page}&page_size=${pageSize}`);
      const batch = res?.data || [];
      contacts.push(...batch);
      if (contacts.length >= (res?.total ?? 0) || batch.length === 0) break;
      page++;
    }
    return contacts;
  }

  async getAccount(accountId) {
    return this.request('GET', `/accounts/${encodeURIComponent(accountId)}`);
  }

  async createAccount(payload) {
    return this.request('POST', '/accounts', payload);
  }

  async updateAccount(accountId, payload) {
    return this.request('PATCH', `/accounts/${encodeURIComponent(accountId)}`, payload);
  }

  async createContact(payload) {
    return this.request('POST', '/contacts', payload);
  }

  async updateContact(contactId, payload) {
    return this.request('PATCH', `/contacts/${encodeURIComponent(contactId)}`, payload);
  }
}
