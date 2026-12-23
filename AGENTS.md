# Project Guidelines

## Tests

All test files must be placed in the `tests/` directory. Do not add test files to the project root or any other location.

## Package Manager

Bun is the only package manager for this project. Do not use npm, yarn, or pnpm.

## Build Verification

Before stating work is complete, run `bun run build`, `bun run check` and `bun run test` to verify the application builds and passes typecheck, lint, formatting, and tests. Use `bun run test`, not `bun test`. If any command fails, fix the errors and repeat until all pass.

## Commit Messages

This project uses [Conventional Commits](https://www.conventionalcommits.org/) enforced by commitlint. All commit messages must follow:

```
<type>(<optional scope>): <description>
```

| Type       | Purpose                 | Version Bump |
| ---------- | ----------------------- | ------------ |
| `feat`     | New feature             | Minor        |
| `fix`      | Bug fix                 | Patch        |
| `perf`     | Performance improvement | Patch        |
| `docs`     | Documentation only      | None         |
| `chore`    | Maintenance, deps       | None         |
| `refactor` | Code restructuring      | None         |
| `test`     | Adding/fixing tests     | None         |
| `style`    | Formatting              | None         |
| `ci`       | CI/CD changes           | None         |

Breaking changes: add `!` after type (e.g. `feat!: redesign popup UI`) or include `BREAKING CHANGE:` in the commit body. This triggers a major version bump.

Commitlint also limits commit body lines to 100 characters.

## Releases

Releases are automated via semantic-release. On push to `main`, the CI workflow analyzes commits since the last release, bumps the version in `manifest.json`, generates a changelog, and creates a GitHub release with the packaged zip. Do not manually edit `CHANGELOG.md`.

Each release zip is also uploaded to the Chrome Web Store and submitted for review, so merging a `fix`, `feat`, `perf`, or breaking change to `main` ships to users once Google approves it. Setup and retries are documented in `docs/chrome-web-store-publishing.md`; retry a failed store upload with the manual `publish` action for the existing release tag.

The `@semantic-release/exec` commands in `.releaserc.json` are lodash templates, so shell `${VAR}` syntax there is evaluated as JavaScript and breaks the release.

Browser-extension automation cannot read or click the Chrome Web Store or its developer dashboard (public listing pages can still be fetched over plain HTTP), so ask the owner to do signed-in actions such as replying to reviews or changing dashboard settings.

## Version Bumps

Every PR must bump the `version` field in `manifest.json`. Use semantic versioning:

- **Patch** (e.g. 1.4.0 → 1.4.1): bug fixes, performance improvements
- **Minor** (e.g. 1.4.0 → 1.5.0): new features
- **Major** (e.g. 1.4.0 → 2.0.0): breaking changes

This ensures the Chrome Web Store accepts each new upload, which requires a strictly increasing version.

Note that semantic-release overwrites the `manifest.json` version at release time, working from the last git tag, so a PR's bump does not set the released version.

## Supermarket sites

- Site markup changes without notice, and passing jsdom tests do not prove a site works. Check changes on the live site and build fixtures from captured live HTML.
- Do not move product cards out of their parent element. Sainsbury's split grids sort within their own parent and use CSS transforms instead.
- When the shopper picks the site's own sort, leave it alone and restore the site's order. The helpers are in `src/shared.ts`.
- Identify a results page by pathname and search term only, because tracking parameters change on their own.
