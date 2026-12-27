# LyZ citation safety implementation plan

> Completed for LyZ 5.1.1 after the 5.1.0 code review. See the [validation results](../../../ZOTERO_LYX_RUNTIME_TEST.md).

Keep the Zotero 7–10 bootstrap, SQLite schema, existing journals and LyX protocol compatible. Use the existing key-update coordinator and Node tests. Run installed checks only on isolated copies.

## Review Focus

Check a final name collision, changed or shared keys, a document switch during export, a database failure on the second key, and a crash on first creation. Do not retry a command that might have succeeded.

### Task 1: P0 citation safety

- [x] Exercise the save picker, named backup directory, shared file, mixed selection, translator collisions and switched document in tests/citation-safety.test.js. Run node --test tests/citation-safety.test.js and confirm failures.
- [x] In lyz.js validate the final .bib path, reconcile the header, export new items after any coordinated update, validate all keys, recheck the document and retire the recursive backup writer. Use LyZKeyUpdate.run for existing files. Run the same tests until green.

### Task 2: P1 durable writes and acknowledgements

- [x] Inject SQLite, write and transport failures and interrupt a new-file write. Expect rollback, retained user edits and no second insertion.
- [x] Extend key-update-service.js and database-service.js to commit document and keys together with the recovery marker, and use requireCommand in lyz.js. Run node --test tests/citation*.test.js tests/key*.test.js tests/core.test.js.

### Task 3: P2 platform, build and localization

- [x] Reproduce alias failures, null Fluent arguments and stale XPI content. Normalize paths in tests and lookup, fix locale-service.js, refresh the archive with make. Verify npm test and two builds.

### Task 4: P3 cleanup and performance

- [x] Check callers and add a suffix collision regression. Replace linear searches in bibtex-service.js with a set and suffix cursors. Remove the seven unused functions identified in review. Verify npm test, npm run check, make clean all, unzip -t build/lyz.xpi, git diff --check and isolated installed macOS checks.
