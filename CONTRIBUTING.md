# Contributing

Thanks for helping with the Zakat Water Ledger prototype. This repo follows the tawf-labs SDLC baseline.

## Branch and pull request flow

1. Create a branch from `main`. Use a short prefix such as `feat/`, `fix/`, `chore/`, or `docs/`.
2. Keep the change focused. Do not mix contract changes with unrelated docs.
3. Open a pull request against `main`. Describe what changed and how you verified it.
4. Request a review. A change to `contracts/` needs a review before merge.
5. CI must be green before merge. Do not merge with failing or pending checks.
6. Commits must be signed. Configure GPG signing before you commit:
   `git config --local commit.gpgsign true`.
7. The PR body must keep the generated footer line at the end.

## Local checks

Run the same steps as CI before you push:

```bash
npm ci
npm run lint
npm run typecheck
npx hardhat compile --force
npx hardhat test
npx hardhat run scripts/run-scenarios.ts --network hardhat
```

`npm run lint` runs solhint on `contracts/` and a Prettier check on the TypeScript scripts and tests.
Use `npm run format:ts` to apply the TypeScript formatting. Do not change contract behaviour just to satisfy a linter.

## Secrets and networks

Never commit `.env`, private keys, RPC credentials, or API keys. Use `.env.example` as the template and keep real values in a local `.env`, which is ignored by git.
Use testnets only. Never send a transaction with real funds from this repository, and never paste a funded key into an issue, a PR, or a log.

## Research questions

Open questions for the paper authors live in issue #1. Add a comment there rather than starting a parallel discussion in a PR.
