# Security Policy

## Reporting a vulnerability

Please report vulnerabilities privately. Use GitHub private vulnerability reporting on this repository, or contact a tawf-labs maintainer directly. Do not open a public issue for a security problem, and do not include an exploit that could be reused before a fix is available.

Include the affected file or contract function, the conditions needed to reproduce the issue, and the impact you observed. We will acknowledge the report and agree on a disclosure timeline with you.

## Scope and networks

This repository is a research prototype. Use testnets only. Do not use real funds, funded wallets, or production credentials with any script here. Private keys belong in a local `.env` file that is never committed. The `.env.example` file contains placeholders only.

The contract is append-only and enforces reporter and verifier roles. Findings about access control, document hash reuse, attestation, or the integrity flags are especially welcome.

## Supported versions

Only the current `main` branch receives fixes. Please update to the latest commit before reporting an issue.
