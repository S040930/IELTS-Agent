# Repository Guidelines

## Project Structure & Module Organization

The React and TypeScript frontend lives in `src/`: `components/` contains screens, `services/` handles client behavior, `shared/` holds domain types, and `i18n/` contains translations. The Node backend is in `server/`; `api/[...path].ts` adapts it to Vercel. Exam plugins live in `plugins/`, static assets in `public/`, tests in `test/`, and maintenance scripts in `tools/`. Consult `PROJECT.md` for the architecture and documentation index.

## Build, Test, and Development Commands

Use Node.js 22.13 or later and install locked dependencies with `npm ci`.

- `npm run dev` starts the local API and Vite development server.
- `npm run typecheck` checks TypeScript without emitting files.
- `npm test` runs the Node test suite through `tsx`.
- `npm run build` type-checks and builds the production frontend in `dist/`.
- `npm start` runs the server in production mode after building.

## Coding Style & Naming Conventions

Follow the surrounding TypeScript, TSX, and CSS conventions: two-space indentation, semicolons, and descriptive names. Use PascalCase for React components and kebab-case for service and test filenames. Keep shared domain types in `src/shared/` and add user-facing translations to both `src/i18n/messages/en.ts` and `zh.ts`. Dependencies are pinned in `package.json` and `package-lock.json`; update both together.

## Testing Guidelines

Add focused tests under `test/` using the existing `*.test.ts` naming pattern and Node's built-in test runner. Run a single file with `node --import tsx --test test/speaking-mock-call.test.ts`. Run `npm test` and `npm run build` before submitting; the optional PostgreSQL integration test requires a separate test database as described in `README.md`. Never run it against production.

## Commit & Pull Request Guidelines

Recent commits use short, imperative summaries, such as `Harden speaking WebRTC connection`. Keep commits focused. Pull requests should explain the change and its verification, link relevant issues when available, and include screenshots for visible interface changes.

## Security & Configuration

Use `.env.example` and the deployment guide to configure local or cloud services. Do not commit credentials, `.env` files, `.data/`, or generated output. See `docs/deploy-vercel.md` before changing cloud configuration or deploying.
