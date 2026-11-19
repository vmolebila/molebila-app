# System Patterns

## Observed Architecture (Initial)
- Monorepo-style single project layout.
- `src/` likely frontend application code.
- `server/` likely backend/API code.
- `shared/` likely shared interfaces/types/utilities.
- `tests/` and `e2e/` indicate layered testing strategy.

## Key Technical Patterns (Initial)
- TypeScript across stack.
- Build outputs in `dist/` and `dist-server/`.
- Containerization support via `Dockerfile` and `docker-compose.yml`.

## Component Relationships (Initial)
- Frontend consumes backend endpoints.
- Shared module aligns contracts between layers.
- E2E tests validate integrated flows.

## Notes
This file should be updated with concrete module boundaries and design decisions after targeted code analysis.
