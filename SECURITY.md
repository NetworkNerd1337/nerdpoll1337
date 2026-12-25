# Security policy

NerdPoll logs in to network devices and cloud accounts to discover them. It handles device credentials, SNMP communities, and cloud API keys and secrets.

Report a vulnerability in private. Do not open a public issue, and do not send real credentials.

## Supported versions

Security fixes go into the newest [release](docs/releases.md). Upgrade to it to get them. The newest release is `1.1.0`.

## How to report

Use GitHub private vulnerability reporting. Open the Security tab of this repository, then choose **Report a vulnerability**.

The maintainer turns private vulnerability reporting on in the repository settings. This file is the policy those reports follow.

## What to include

- The version, and whether you run NerdPoll with Docker or from source.
- What you expected, what happened, and the steps that show it.
- The smallest configuration or request that demonstrates it. Remove credentials, tokens, account and subscription IDs, and private addresses you do not want the maintainer to see.

Never send a real password, SNMP community, API token, cloud access key, or client secret. A redacted excerpt is enough.

## Response

This is a single-maintainer project. A report is read and answered on a best-effort basis. There is no promised response time.
