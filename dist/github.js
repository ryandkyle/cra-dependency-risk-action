/** The few runner commands the action needs, without the @actions/core dependency. */
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
/** Reads an action input the way the runner passes it: INPUT_ plus the name in upper case, hyphens kept. */
export function getInput(env, name) {
    return (env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`] ?? '').trim();
}
export class RunnerCommands {
    env;
    write;
    constructor(env, write = (l) => process.stdout.write(`${l}\n`)) {
        this.env = env;
        this.write = write;
    }
    mask(value) {
        if (value)
            this.write(`::add-mask::${value}`);
    }
    info(message) {
        this.write(message);
    }
    warning(message) {
        this.write(`::warning::${escapeData(message)}`);
    }
    error(message) {
        this.write(`::error::${escapeData(message)}`);
    }
    setOutput(name, value) {
        const file = this.env.GITHUB_OUTPUT;
        if (!file)
            return this.info(`output ${name}=${value}`);
        const delimiter = `ghadelimiter_${randomUUID()}`;
        appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
    }
    appendSummary(markdown) {
        const file = this.env.GITHUB_STEP_SUMMARY;
        if (file)
            appendFileSync(file, `${markdown}\n`);
        else
            this.info(markdown);
    }
}
function escapeData(s) {
    return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}
