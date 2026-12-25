# Contributing

Thanks for helping. For anything larger than a fix, open an issue first.

- Never include real host names, IP addresses, diagrams, exports or credentials, also not in issues
  and screenshots. Use made-up data.
- Set up as described under "Develop" in the [README](README.md).
- Interface text is Vietnamese. Code, comments and documentation for developers are English.
- A new route needs a permission check and a line in the permission tests in `backend/tests`.
- Released migrations are never edited; add a new file.

Before you send a change:

```sh
cd backend && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
cd frontend && npm run lint && npm test && npm run build
deploy/smoke-test.sh      # when you touch deployment, migrations or backup
```

`cargo test` regenerates `frontend/src/api/types.ts`; commit it with your change.
