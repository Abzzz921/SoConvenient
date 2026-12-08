# SoConvenient

@md/CLAUDE.md

Project notes for future sessions:
- Progress/checkpoint log: `PROGRESS.md`. Setup, architecture and activation steps: `README.md`.
- Server code lives in `app/.server/` (never imported by client code); pure shared logic in `app/shared/`.
- All mutations go through `POST /api/<action>` (`app/.server/api.ts`); loaders call server query functions directly.
