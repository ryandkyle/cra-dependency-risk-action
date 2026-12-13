/** The few runner commands the action needs, without the @actions/core dependency. */
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export type Env = Record<string, string | undefined>;

/** Reads an action input the way the runner passes it: INPUT_ plus the name in upper case, hyphens kept. */
export function getInput(env: Env, name: string): string {
    return (env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`] ?? '').trim();
}

export class RunnerCommands {
    constructor(private readonly env: Env, private readonly write: (line: string) => void = (l) => process.stdout.write(`${l}\n`)) {}

    mask(value: string): void {
        if (value) this.write(`::add-mask::${value}`);
    }

    info(message: string): void {
        this.write(message);
    }

    warning(message: string): void {
        this.write(`::warning::${escapeData(message)}`);
    }

    error(message: string): void {
        this.write(`::error::${escapeData(message)}`);
    }

    setOutput(name: string, value: string): void {
        const file = this.env.GITHUB_OUTPUT;
        if (!file) return this.info(`output ${name}=${value}`);
        const delimiter = `ghadelimiter_${randomUUID()}`;
        appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
    }

    appendSummary(markdown: string): void {
        const file = this.env.GITHUB_STEP_SUMMARY;
        if (file) appendFileSync(file, `${markdown}\n`);
        else this.info(markdown);
    }
}

function escapeData(s: string): string {
    return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}
