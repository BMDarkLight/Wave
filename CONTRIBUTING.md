# Contributing to Wave

Thanks for helping improve Wave. Bug fixes, accessibility improvements, platform work, documentation, and new features are welcome.

## Before you start

- Check existing issues and pull requests so work is not duplicated.
- For a large feature or a behavior change, open an issue first and describe the proposed approach.
- Do not include music files, personal library databases, credentials, signing keys, or device addresses in a contribution.

## Development setup

Wave is a React/Vite frontend with a Rust/Tauri backend. Install Node.js (the current LTS), Rust with `rustup`, and the platform dependencies documented in [docs/INSTALL.md](docs/INSTALL.md). Then run:

```bash
npm ci
npm run dev
```

For a frontend-only browser session, use `npm run vite:dev`.

## Checks before opening a PR

Run the checks that match your change. The frontend workflow expects all of these to pass:

```bash
npm run format:check
npm run lint
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

If you change platform-specific Rust code, also run the relevant target check or build. Mention any unavailable platform test in the pull request.

## Pull requests

- Keep each pull request focused and explain the user-visible result.
- Include reproduction steps for bug fixes and screenshots or a short recording for UI changes.
- Add or update tests for behavior changes, especially library, sync, playback, and device flows.
- Keep generated build output and local configuration out of commits.
- Use a clear imperative commit subject, for example `Fix lyrics wake lock on mobile`.
- Be ready to respond to review feedback and update the branch if CI finds a regression.

By submitting a contribution, you agree that it may be distributed under Wave's [AGPL-3.0 license](LICENSE).
