# EU CRA Dependency Risk Report (GitHub Action)

Check your dependencies on every push or on a schedule: known vulnerabilities, ones that are actively exploited (CISA KEV), how likely exploitation is (FIRST EPSS), end of life runtimes, deprecated packages and license risk. The job summary shows the report, and the step fails when a package reaches the risk level you choose.

It runs the [EU CRA Dependency Risk Report](https://apify.com/signal-nine/cra-dependency-risk) Actor on Apify, so it needs an Apify account and API token. The EU Cyber Resilience Act asks makers of products with digital elements to know their components and handle their vulnerabilities; this report is a starting point for that work, not legal advice.

## Quick start

1. Create a free Apify account and copy your API token from Apify Console, under Settings, API & Integrations.
2. In your repository, add it as a secret named `APIFY_TOKEN` (Settings, Secrets and variables, Actions).
3. Add this workflow. It uses GitHub's own dependency graph to build an SPDX SBOM, so there is nothing else to install.

```yaml
name: Dependency risk
on:
  push:
    branches: [main]
  schedule:
    - cron: '17 6 * * 1'   # weekly, Monday morning UTC
permissions:
  contents: read
jobs:
  report:
    runs-on: ubuntu-latest
    steps:
      - name: Export the SBOM from the dependency graph
        env:
          GH_TOKEN: ${{ github.token }}
        run: gh api repos/${{ github.repository }}/dependency-graph/sbom --jq .sbom > sbom.json
      - uses: ryandkyle/cra-dependency-risk-action@v1.0.0
        with:
          apify-token: ${{ secrets.APIFY_TOKEN }}
          sbom: sbom.json
          fail-threshold: high
          watch-key: ${{ github.repository }}
```

The dependency graph must be on for the repository (it is on by default for public repositories). Packages are checked at the exact versions in the SBOM, so commit a lockfile; without one the dependency graph may list version ranges, which the report skips and lists as skipped. Any CycloneDX or SPDX 2.x JSON SBOM works, for example one made by Syft or `cyclonedx-npm`.

## Cost

Each checked package is charged to your Apify account at the Actor's Store price, which is shown on its [Store page](https://apify.com/signal-nine/cra-dependency-risk). Apify's free plan includes monthly platform credit. `max-charge-usd` caps each run (default $5); when a run reaches the cap it stops checking packages and the step warns you. To spend less, run weekly instead of on every push, and use `max-packages`.

## Watch mode

Set `watch-key` to a name for this product, such as the repository name. Each run is compared with the last run under that name, and the summary gets a "Changes" section: new vulnerabilities, ones newly added to the CISA KEV list, EPSS rising past 10%, packages reaching end of life, and added or removed packages. Set `fail-on-alerts: true` to fail the step when something new needs attention, even if the overall risk level is unchanged. The snapshots are kept in a key-value store called `cra-dependency-risk-watch` in your own Apify account.

## Inputs

| Input | Default | What it does |
|---|---|---|
| `apify-token` | required | Apify API token, from a secret |
| `sbom` | | Path to a CycloneDX or SPDX 2.x JSON SBOM |
| `packages` | | Package URLs, one per line or comma separated, such as `pkg:npm/lodash@4.17.20` |
| `fail-threshold` | `high` | Fail when a package reaches `critical`, `high`, `medium` or `low`; `none` never fails |
| `watch-key` | | Turns on watch mode |
| `fail-on-alerts` | `false` | Watch mode: fail on new alerts |
| `check-exploitation` | `true` | CISA KEV and FIRST EPSS |
| `check-project-health` | `true` | License, deprecation and OpenSSF Scorecard from deps.dev |
| `check-end-of-life` | `true` | End of life data from endoflife.date |
| `max-packages` | `500` | Most packages per run |
| `max-charge-usd` | `5` | Most a run may charge, in US dollars |
| `timeout-minutes` | `15` | How long to wait for the report |
| `actor` | `signal-nine/cra-dependency-risk` | Change only to run your own copy |

Give at least one of `sbom` and `packages`.

## Outputs

`passed`, `packages-reported`, `critical-count`, `high-count`, `medium-count`, `low-count`, `known-exploited-count`, `watch-status` (`first_run`, `alerts`, `changes` or `no_changes`), `alert-count` and `run-url` (the full results on Apify, including the per-package dataset).

Example: post the counts somewhere else in a later step.

```yaml
      - uses: ryandkyle/cra-dependency-risk-action@v1.0.0
        id: risk
        with:
          apify-token: ${{ secrets.APIFY_TOKEN }}
          sbom: sbom.json
          fail-threshold: none
      - run: echo "${{ steps.risk.outputs.high-count }} high risk packages, details at ${{ steps.risk.outputs.run-url }}"
```

## Privacy and security

The action sends the package names and versions in your SBOM to Apify, and the Actor looks them up in public sources (OSV, CISA KEV, FIRST EPSS, deps.dev, endoflife.date). Your source code is not sent. The token is masked in the logs and goes only to the Apify API in an authorization header.

## Data sources and credits

Vulnerability data from [OSV](https://osv.dev), the [CISA Known Exploited Vulnerabilities catalog](https://www.cisa.gov/known-exploited-vulnerabilities-catalog), [EPSS](https://www.first.org/epss) by FIRST, [deps.dev](https://deps.dev) and [endoflife.date](https://endoflife.date). The Actor's Store page lists each source's terms.

## Development

```sh
npm ci
npm run typecheck
npm test
npm run build   # writes dist/, which is committed because the runner runs dist/index.js
```

The action has no runtime dependencies. CI checks that `dist/` matches the source.

## License

MIT. The Actor it runs on Apify is a paid service with its own terms.
