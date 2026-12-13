/** The action's logic, kept free of process globals so it can be tested with a fake Apify API. */
import { readFile } from 'node:fs/promises';
import { ApifyClient } from './apify.js';
import { getInput, RunnerCommands, type Env } from './github.js';

export const DEFAULT_ACTOR = 'signal-nine/cra-dependency-risk';
const LEVELS = ['none', 'critical', 'high', 'medium', 'low'];

export interface ActionInputs {
    apifyToken: string;
    actor: string;
    sbomPath: string;
    packages: string[];
    failThreshold: string;
    watchKey: string;
    failOnAlerts: boolean;
    checkExploitation: boolean;
    checkProjectHealth: boolean;
    checkEndOfLife: boolean;
    maxPackages: number;
    maxChargeUsd: number;
    timeoutMinutes: number;
}

/** The parts of the Actor's OUTPUT record the action reads. */
interface RunOutput {
    packagesRequested: number;
    packagesReported: number;
    byRiskLevel: Record<string, number>;
    knownExploited: unknown[];
    passed: boolean;
    failThreshold: string;
    stoppedAtChargeLimit?: boolean;
    watch?: { status: string; alertCount: number; changeCount: number };
}

export class InputError extends Error {}

const bool = (value: string, fallback: boolean) => (value === '' ? fallback : /^(true|yes|1)$/i.test(value));

function positive(value: string, fallback: number, name: string): number {
    if (value === '') return fallback;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) throw new InputError(`${name} must be a positive number, not "${value}".`);
    return n;
}

export function readInputs(env: Env): ActionInputs {
    const apifyToken = getInput(env, 'apify-token');
    if (!apifyToken) throw new InputError('Set apify-token to an Apify API token, stored as a repository secret.');
    const failThreshold = getInput(env, 'fail-threshold') || 'high';
    if (!LEVELS.includes(failThreshold)) throw new InputError(`fail-threshold must be one of ${LEVELS.join(', ')}, not "${failThreshold}".`);
    const packages = getInput(env, 'packages')
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
    const sbomPath = getInput(env, 'sbom');
    if (!sbomPath && !packages.length) throw new InputError('Give an sbom file path, a list of packages, or both.');
    return {
        apifyToken,
        actor: getInput(env, 'actor') || DEFAULT_ACTOR,
        sbomPath,
        packages,
        failThreshold,
        watchKey: getInput(env, 'watch-key'),
        failOnAlerts: bool(getInput(env, 'fail-on-alerts'), false),
        checkExploitation: bool(getInput(env, 'check-exploitation'), true),
        checkProjectHealth: bool(getInput(env, 'check-project-health'), true),
        checkEndOfLife: bool(getInput(env, 'check-end-of-life'), true),
        maxPackages: Math.floor(positive(getInput(env, 'max-packages'), 500, 'max-packages')),
        maxChargeUsd: positive(getInput(env, 'max-charge-usd'), 5, 'max-charge-usd'),
        timeoutMinutes: positive(getInput(env, 'timeout-minutes'), 15, 'timeout-minutes'),
    };
}

/** Builds the Actor input. The SBOM is sent as parsed JSON, the way the Actor's input schema expects it. */
export async function buildActorInput(inputs: ActionInputs, read: (path: string) => Promise<string> = (p) => readFile(p, 'utf8')): Promise<Record<string, unknown>> {
    const input: Record<string, unknown> = {
        failThreshold: inputs.failThreshold,
        checkExploitation: inputs.checkExploitation,
        checkProjectHealth: inputs.checkProjectHealth,
        checkEndOfLife: inputs.checkEndOfLife,
        maxPackages: inputs.maxPackages,
    };
    if (inputs.packages.length) input.packages = inputs.packages;
    if (inputs.watchKey) input.watchKey = inputs.watchKey;
    if (inputs.sbomPath) {
        let text: string;
        try {
            text = await read(inputs.sbomPath);
        } catch {
            throw new InputError(`Could not read the SBOM file ${inputs.sbomPath}.`);
        }
        try {
            input.sbom = JSON.parse(text);
        } catch {
            throw new InputError(`${inputs.sbomPath} is not JSON. The report reads CycloneDX or SPDX 2.x JSON.`);
        }
    }
    return input;
}

export const runUrl = (runId: string) => `https://console.apify.com/view/runs/${runId}`;

export interface RunDeps {
    fetchImpl?: typeof fetch;
    commands?: RunnerCommands;
    read?: (path: string) => Promise<string>;
    now?: () => number;
}

/** Runs the report and returns the exit code. The token is masked in logs and never printed. */
export async function runAction(env: Env, deps: RunDeps = {}): Promise<number> {
    const commands = deps.commands ?? new RunnerCommands(env);
    const now = deps.now ?? Date.now;
    let inputs: ActionInputs;
    let actorInput: Record<string, unknown>;
    try {
        inputs = readInputs(env);
        commands.mask(inputs.apifyToken);
        actorInput = await buildActorInput(inputs, deps.read);
    } catch (error) {
        commands.error((error as Error).message);
        return 1;
    }

    const client = new ApifyClient(inputs.apifyToken, deps.fetchImpl ?? fetch);
    const deadline = now() + inputs.timeoutMinutes * 60_000;
    try {
        commands.info(`Starting ${inputs.actor} (charges stop at $${inputs.maxChargeUsd} for this run).`);
        const started = await client.startRun(inputs.actor, actorInput, { maxTotalChargeUsd: inputs.maxChargeUsd, timeoutSecs: Math.ceil(inputs.timeoutMinutes * 60) });
        const run = await client.waitForRun(started, deadline, now);
        const url = runUrl(run.id);
        commands.setOutput('run-url', url);
        if (run.status !== 'SUCCEEDED') {
            const ended = ['FAILED', 'TIMED-OUT', 'ABORTED'].includes(run.status);
            commands.error(ended ? `The run ended ${run.status}${run.statusMessage ? `: ${run.statusMessage}` : ''}. See ${url}` : `The run did not finish within ${inputs.timeoutMinutes} minutes. It is still going at ${url}`);
            return 1;
        }

        const [outputText, report] = await Promise.all([client.getRecord(run.defaultKeyValueStoreId, 'OUTPUT'), client.getRecord(run.defaultKeyValueStoreId, 'REPORT')]);
        if (!outputText) {
            commands.error(`The run finished without an OUTPUT record. See ${url}`);
            return 1;
        }
        const output = JSON.parse(outputText) as RunOutput;
        commands.setOutput('passed', String(output.passed));
        commands.setOutput('packages-reported', String(output.packagesReported));
        for (const level of ['critical', 'high', 'medium', 'low']) commands.setOutput(`${level}-count`, String(output.byRiskLevel?.[level] ?? 0));
        commands.setOutput('known-exploited-count', String(output.knownExploited?.length ?? 0));
        commands.setOutput('watch-status', output.watch?.status ?? '');
        commands.setOutput('alert-count', String(output.watch?.alertCount ?? 0));
        commands.appendSummary(report ?? `Report finished: ${output.packagesReported} packages.`);
        commands.appendSummary(`\nFull results on Apify: ${url}`);

        if (output.stoppedAtChargeLimit) commands.warning(`The run stopped at the $${inputs.maxChargeUsd} charge limit, so some packages were not checked. Raise max-charge-usd to check them all.`);
        let failed = false;
        if (output.failThreshold !== 'none' && !output.passed) {
            commands.error(`At least one package reached the "${output.failThreshold}" risk level. The job summary lists them.`);
            failed = true;
        }
        if (inputs.failOnAlerts && output.watch?.status === 'alerts') {
            commands.error(`Watch "${inputs.watchKey}": ${output.watch.alertCount} alert(s) since the last run.`);
            failed = true;
        }
        return failed ? 1 : 0;
    } catch (error) {
        commands.error((error as Error).message);
        return 1;
    }
}
