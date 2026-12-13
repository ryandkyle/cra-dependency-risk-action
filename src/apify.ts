/** A small client for the parts of the Apify API the action uses. */
export interface ApifyRun {
    id: string;
    status: string;
    defaultKeyValueStoreId: string;
    statusMessage?: string;
}

export const TERMINAL_STATUSES = ['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'];

export class ApifyApiError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
    }
}

export class ApifyClient {
    constructor(
        private readonly token: string,
        private readonly fetchImpl: typeof fetch = fetch,
        private readonly baseUrl = 'https://api.apify.com/v2',
    ) {}

    /** Starts the Actor. waitForFinish holds the call open for up to 60 seconds so short runs need no polling. */
    async startRun(actorId: string, input: unknown, options: { maxTotalChargeUsd?: number; timeoutSecs?: number } = {}): Promise<ApifyRun> {
        const query = new URLSearchParams({ waitForFinish: '60' });
        if (options.maxTotalChargeUsd !== undefined) query.set('maxTotalChargeUsd', String(options.maxTotalChargeUsd));
        if (options.timeoutSecs !== undefined) query.set('timeout', String(options.timeoutSecs));
        const body = await this.request(`/acts/${encodeURIComponent(actorId.replace('/', '~'))}/runs?${query}`, { method: 'POST', body: JSON.stringify(input), headers: { 'content-type': 'application/json' } });
        return (body as { data: ApifyRun }).data;
    }

    async getRun(runId: string, waitSecs = 60): Promise<ApifyRun> {
        const body = await this.request(`/actor-runs/${encodeURIComponent(runId)}?waitForFinish=${waitSecs}`);
        return (body as { data: ApifyRun }).data;
    }

    /** Waits until the run ends or the deadline passes, and returns the last state seen. */
    async waitForRun(run: ApifyRun, deadlineMs: number, now: () => number = Date.now): Promise<ApifyRun> {
        let current = run;
        while (!TERMINAL_STATUSES.includes(current.status) && now() < deadlineMs) {
            const waitSecs = Math.max(1, Math.min(60, Math.ceil((deadlineMs - now()) / 1000)));
            current = await this.getRun(current.id, waitSecs);
        }
        return current;
    }

    /** A record from a key-value store as text, or null when it does not exist. */
    async getRecord(storeId: string, key: string): Promise<string | null> {
        const response = await this.fetchImpl(`${this.baseUrl}/key-value-stores/${encodeURIComponent(storeId)}/records/${encodeURIComponent(key)}`, { headers: this.headers() });
        if (response.status === 404) return null;
        if (!response.ok) throw new ApifyApiError(`Apify API returned ${response.status} for record ${key}.`, response.status);
        return response.text();
    }

    private headers(extra: Record<string, string> = {}): Record<string, string> {
        return { authorization: `Bearer ${this.token}`, ...extra };
    }

    private async request(path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<unknown> {
        const response = await this.fetchImpl(`${this.baseUrl}${path}`, { method: init.method ?? 'GET', body: init.body, headers: this.headers(init.headers) });
        const text = await response.text();
        if (!response.ok) {
            let detail = '';
            try {
                detail = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? '';
            } catch {
                // Not JSON; the status code says enough.
            }
            const hint = response.status === 401 ? ' Check the apify-token input.' : '';
            throw new ApifyApiError(`Apify API returned ${response.status}${detail ? `: ${detail}` : ''}.${hint}`, response.status);
        }
        return JSON.parse(text);
    }
}
