import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApifyClient } from '../src/apify.js';
import { getInput, RunnerCommands, type Env } from '../src/github.js';
import { buildActorInput, readInputs, runAction } from '../src/run.js';

const TOKEN = 'apify_api_secret_value';

function baseEnv(extra: Env = {}): Env {
    const dir = mkdtempSync(join(tmpdir(), 'cra-action-'));
    const output = join(dir, 'output');
    const summary = join(dir, 'summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    return { 'INPUT_APIFY-TOKEN': TOKEN, INPUT_PACKAGES: 'pkg:npm/lodash@4.17.20', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...extra };
}

function outputs(env: Env): Record<string, string> {
    const text = readFileSync(env.GITHUB_OUTPUT!, 'utf8');
    const result: Record<string, string> = {};
    for (const m of text.matchAll(/^([\w-]+)<<(\S+)\n([\s\S]*?)\n\2$/gm)) result[m[1]] = m[3];
    return result;
}

interface FakeOptions {
    runStatuses?: string[];
    output?: Record<string, unknown> | null;
    report?: string | null;
    startStatus?: number;
}

/** A fake Apify API that records each call. */
function fakeApify(options: FakeOptions = {}) {
    const calls: { url: string; method: string; body?: string; auth?: string }[] = [];
    const statuses = [...(options.runStatuses ?? ['SUCCEEDED'])];
    const output = options.output === undefined ? { packagesRequested: 1, packagesReported: 1, byRiskLevel: { critical: 0, high: 1, medium: 0, low: 0 }, knownExploited: [], passed: false, failThreshold: 'high' } : options.output;
    const report = options.report === undefined ? '# Dependency risk report\n' : options.report;
    const fetchImpl = (async (url: string, init: RequestInit) => {
        const headers = init.headers as Record<string, string>;
        calls.push({ url, method: init.method ?? 'GET', body: init.body as string | undefined, auth: headers?.authorization });
        const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
        if (url.includes('/acts/')) {
            if (options.startStatus) return json({ error: { message: 'User was not found or authentication token is not valid' } }, options.startStatus);
            return json({ data: { id: 'run1', status: statuses.shift() ?? 'SUCCEEDED', defaultKeyValueStoreId: 'kv1' } });
        }
        if (url.includes('/actor-runs/')) return json({ data: { id: 'run1', status: statuses.shift() ?? 'SUCCEEDED', defaultKeyValueStoreId: 'kv1', statusMessage: 'stopped' } });
        if (url.endsWith('/records/OUTPUT')) return output === null ? new Response('', { status: 404 }) : json(output);
        if (url.endsWith('/records/REPORT')) return report === null ? new Response('', { status: 404 }) : new Response(report, { status: 200 });
        return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
}

function capture(env: Env) {
    const lines: string[] = [];
    return { commands: new RunnerCommands(env, (l) => lines.push(l)), lines };
}

describe('inputs', () => {
    it('reads hyphenated inputs the way the runner passes them', () => {
        expect(getInput({ 'INPUT_WATCH-KEY': ' my-app ' }, 'watch-key')).toBe('my-app');
    });

    it('needs a token and something to check', () => {
        expect(() => readInputs({ INPUT_PACKAGES: 'pkg:npm/a@1' })).toThrow(/apify-token/);
        expect(() => readInputs({ 'INPUT_APIFY-TOKEN': 't' })).toThrow(/sbom file path, a list of packages/);
    });

    it('applies defaults and splits packages on lines and commas', () => {
        const inputs = readInputs({ 'INPUT_APIFY-TOKEN': 't', INPUT_PACKAGES: 'pkg:npm/a@1\npkg:npm/b@2, pkg:npm/c@3\n' });
        expect(inputs.packages).toEqual(['pkg:npm/a@1', 'pkg:npm/b@2', 'pkg:npm/c@3']);
        expect(inputs).toMatchObject({ actor: 'signal-nine/cra-dependency-risk', failThreshold: 'high', maxPackages: 500, maxChargeUsd: 5, failOnAlerts: false, checkExploitation: true });
    });

    it('rejects a bad threshold or limit', () => {
        expect(() => readInputs(baseEnv({ 'INPUT_FAIL-THRESHOLD': 'severe' }))).toThrow(/fail-threshold/);
        expect(() => readInputs(baseEnv({ 'INPUT_MAX-CHARGE-USD': '-1' }))).toThrow(/max-charge-usd/);
    });

    it('sends the SBOM as parsed JSON and explains a bad file', async () => {
        const inputs = readInputs(baseEnv({ INPUT_SBOM: 'sbom.json', 'INPUT_WATCH-KEY': 'prod' }));
        const input = await buildActorInput(inputs, async () => '{"bomFormat":"CycloneDX","components":[]}');
        expect(input).toMatchObject({ sbom: { bomFormat: 'CycloneDX' }, watchKey: 'prod', packages: ['pkg:npm/lodash@4.17.20'] });
        await expect(buildActorInput(inputs, async () => 'not json')).rejects.toThrow(/not JSON/);
        await expect(buildActorInput(inputs, async () => Promise.reject(new Error('ENOENT')))).rejects.toThrow(/Could not read/);
    });
});

describe('client', () => {
    it('starts the Actor by its API name with the charge cap and a bearer token', async () => {
        const { fetchImpl, calls } = fakeApify();
        await new ApifyClient('tok', fetchImpl).startRun('signal-nine/cra-dependency-risk', { packages: [] }, { maxTotalChargeUsd: 2, timeoutSecs: 900 });
        expect(calls[0].url).toBe('https://api.apify.com/v2/acts/signal-nine~cra-dependency-risk/runs?waitForFinish=60&maxTotalChargeUsd=2&timeout=900');
        expect(calls[0].method).toBe('POST');
        expect(calls[0].auth).toBe('Bearer tok');
        expect(calls[0].url).not.toContain('tok');
    });

    it('polls until the run ends', async () => {
        const { fetchImpl, calls } = fakeApify({ runStatuses: ['RUNNING', 'RUNNING', 'SUCCEEDED'] });
        const client = new ApifyClient('tok', fetchImpl);
        const started = await client.startRun('a/b', {});
        const run = await client.waitForRun(started, Number.MAX_SAFE_INTEGER);
        expect(run.status).toBe('SUCCEEDED');
        expect(calls.filter((c) => c.url.includes('/actor-runs/'))).toHaveLength(2);
    });

    it('stops polling at the deadline', async () => {
        const { fetchImpl } = fakeApify({ runStatuses: ['RUNNING', 'RUNNING', 'RUNNING', 'RUNNING'] });
        const client = new ApifyClient('tok', fetchImpl);
        let t = 0;
        const run = await client.waitForRun(await client.startRun('a/b', {}), 2, () => t++);
        expect(run.status).toBe('RUNNING');
    });
});

describe('runAction', () => {
    it('fails the step when a package reaches the threshold, and writes outputs and the summary', async () => {
        const env = baseEnv();
        const { fetchImpl } = fakeApify();
        const { commands, lines } = capture(env);
        expect(await runAction(env, { fetchImpl, commands })).toBe(1);
        expect(outputs(env)).toMatchObject({ passed: 'false', 'high-count': '1', 'run-url': 'https://console.apify.com/view/runs/run1', 'watch-status': '' });
        expect(readFileSync(env.GITHUB_STEP_SUMMARY!, 'utf8')).toContain('# Dependency risk report');
        expect(lines).toContain(`::add-mask::${TOKEN}`);
        expect(lines.some((l) => l.startsWith('::error::') && l.includes('"high" risk level'))).toBe(true);
        expect(lines.filter((l) => !l.startsWith('::add-mask::')).join('\n')).not.toContain(TOKEN);
    });

    it('passes when nothing reaches the threshold', async () => {
        const env = baseEnv();
        const { fetchImpl } = fakeApify({ output: { packagesRequested: 1, packagesReported: 1, byRiskLevel: { critical: 0, high: 0, medium: 1, low: 0 }, knownExploited: [], passed: true, failThreshold: 'high' } });
        expect(await runAction(env, { fetchImpl, commands: capture(env).commands })).toBe(0);
        expect(outputs(env).passed).toBe('true');
    });

    it('fails on watch alerts only when asked', async () => {
        const output = { packagesRequested: 1, packagesReported: 1, byRiskLevel: { critical: 0, high: 0, medium: 0, low: 1 }, knownExploited: [], passed: true, failThreshold: 'none', watch: { status: 'alerts', alertCount: 2, changeCount: 3 } };
        const quiet = baseEnv({ 'INPUT_WATCH-KEY': 'prod' });
        expect(await runAction(quiet, { fetchImpl: fakeApify({ output }).fetchImpl, commands: capture(quiet).commands })).toBe(0);
        expect(outputs(quiet)).toMatchObject({ 'watch-status': 'alerts', 'alert-count': '2' });
        const strict = baseEnv({ 'INPUT_WATCH-KEY': 'prod', 'INPUT_FAIL-ON-ALERTS': 'true' });
        const { commands, lines } = capture(strict);
        expect(await runAction(strict, { fetchImpl: fakeApify({ output }).fetchImpl, commands })).toBe(1);
        expect(lines.some((l) => l.includes('2 alert(s)'))).toBe(true);
    });

    it('warns when the charge cap cut the run short', async () => {
        const env = baseEnv({ 'INPUT_FAIL-THRESHOLD': 'none' });
        const output = { packagesRequested: 900, packagesReported: 250, byRiskLevel: {}, knownExploited: [], passed: true, failThreshold: 'none', stoppedAtChargeLimit: true };
        const { commands, lines } = capture(env);
        expect(await runAction(env, { fetchImpl: fakeApify({ output }).fetchImpl, commands })).toBe(0);
        expect(lines.some((l) => l.startsWith('::warning::') && l.includes('charge limit'))).toBe(true);
    });

    it('reports a failed run with its link', async () => {
        const env = baseEnv();
        const { commands, lines } = capture(env);
        expect(await runAction(env, { fetchImpl: fakeApify({ runStatuses: ['RUNNING', 'FAILED'] }).fetchImpl, commands })).toBe(1);
        expect(lines.some((l) => l.includes('ended FAILED') && l.includes('/view/runs/run1'))).toBe(true);
    });

    it('explains a rejected token without echoing it', async () => {
        const env = baseEnv();
        const { commands, lines } = capture(env);
        expect(await runAction(env, { fetchImpl: fakeApify({ startStatus: 401 }).fetchImpl, commands })).toBe(1);
        const error = lines.find((l) => l.startsWith('::error::'))!;
        expect(error).toContain('Check the apify-token input');
        expect(error).not.toContain(TOKEN);
    });

    it('fails when the run left no OUTPUT record', async () => {
        const env = baseEnv();
        const { commands, lines } = capture(env);
        expect(await runAction(env, { fetchImpl: fakeApify({ output: null }).fetchImpl, commands })).toBe(1);
        expect(lines.some((l) => l.includes('without an OUTPUT record'))).toBe(true);
    });

    it('stops before calling Apify when the inputs are wrong', async () => {
        const env = baseEnv({ INPUT_PACKAGES: '', INPUT_SBOM: '' });
        const { fetchImpl, calls } = fakeApify();
        expect(await runAction(env, { fetchImpl, commands: capture(env).commands })).toBe(1);
        expect(calls).toHaveLength(0);
    });
});
