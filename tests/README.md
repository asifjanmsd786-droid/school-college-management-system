# Legacy verification scripts

These CommonJS scripts are retained as historical/manual verification utilities and are not part of the default automated test command.

Run an individual script from the repository root only after reviewing its contents and confirming its environment requirements. Do not point these scripts at production databases or production services.

The supported automated checks are defined in the root `package.json`:
- `npm test` — unit and static regression tests
- `npm run test:integration` — isolated MongoDB integration suite
- `npm run lint` — TypeScript type-check
- `npm run build:vercel` — integrated Vercel build

Some scripts may require local services, environment variables, or credentials. Never commit real credentials or production data.
