## Summary

## Closes #

## Testing notes

## Checklist

- [ ] All checks pass locally, `node scripts/check-routes.mjs` and `node scripts/check-acceptance.mjs` included
- [ ] New or changed routes: in the `docs/api.md` route table, with a server test of what they do
- [ ] Bug fix: a test that fails without the fix
- [ ] Page changes: the page's browser tests and `npm run test:quick --prefix e2e` pass; the page's row IDs of `docs/acceptance.md` listed under Testing notes
- [ ] New feature: its rows in `docs/acceptance.md`, each with a browser test named by its ID
- [ ] Docs updated per `docs/README.md`
- [ ] Changelog Unreleased entry
- [ ] No version bump
- [ ] Adds or changes a dependency? Approved in the issue
- [ ] Test data is synthetic: no real hostnames, IPs, credentials, or cloud account IDs
