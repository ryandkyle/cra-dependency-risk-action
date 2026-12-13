export const TERMINAL_STATUSES = ['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'];
export class ApifyApiError extends Error {
    status;
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}
export class ApifyClient {
    token;
    fetchImpl;
    baseUrl;
    constructor(token, fetchImpl = fetch, baseUrl = 'https://api.apify.com/v2') {
        this.token = token;
        this.fetchImpl = fetchImpl;
        this.baseUrl = baseUrl;
    }
    /** Starts the Actor. waitForFinish holds the call open for up to 60 seconds so short runs need no polling. */
    async startRun(actorId, input, options = {}) {
        const query = new URLSearchParams({ waitForFinish: '60' });
        if (options.maxTotalChargeUsd !== undefined)
            query.set('maxTotalChargeUsd', String(options.maxTotalChargeUsd));
        if (options.timeoutSecs !== undefined)
            query.set('timeout', String(options.timeoutSecs));
        const body = await this.request(`/acts/${encodeURIComponent(actorId.replace('/', '~'))}/runs?${query}`, { method: 'POST', body: JSON.stringify(input), headers: { 'content-type': 'application/json' } });
        return body.data;
    }
    async getRun(runId, waitSecs = 60) {
        const body = await this.request(`/actor-runs/${encodeURIComponent(runId)}?waitForFinish=${waitSecs}`);
        return body.data;
    }
    /** Waits until the run ends or the deadline passes, and returns the last state seen. */
    async waitForRun(run, deadlineMs, now = Date.now) {
        let current = run;
        while (!TERMINAL_STATUSES.includes(current.status) && now() < deadlineMs) {
            const waitSecs = Math.max(1, Math.min(60, Math.ceil((deadlineMs - now()) / 1000)));
            current = await this.getRun(current.id, waitSecs);
        }
        return current;
    }
    /** A record from a key-value store as text, or null when it does not exist. */
    async getRecord(storeId, key) {
        const response = await this.fetchImpl(`${this.baseUrl}/key-value-stores/${encodeURIComponent(storeId)}/records/${encodeURIComponent(key)}`, { headers: this.headers() });
        if (response.status === 404)
            return null;
        if (!response.ok)
            throw new ApifyApiError(`Apify API returned ${response.status} for record ${key}.`, response.status);
        return response.text();
    }
    headers(extra = {}) {
        return { authorization: `Bearer ${this.token}`, ...extra };
    }
    async request(path, init = {}) {
        const response = await this.fetchImpl(`${this.baseUrl}${path}`, { method: init.method ?? 'GET', body: init.body, headers: this.headers(init.headers) });
        const text = await response.text();
        if (!response.ok) {
            let detail = '';
            try {
                detail = JSON.parse(text).error?.message ?? '';
            }
            catch {
                // Not JSON; the status code says enough.
            }
            const hint = response.status === 401 ? ' Check the apify-token input.' : '';
            throw new ApifyApiError(`Apify API returned ${response.status}${detail ? `: ${detail}` : ''}.${hint}`, response.status);
        }
        return JSON.parse(text);
    }
}
