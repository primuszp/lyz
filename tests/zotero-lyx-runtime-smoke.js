// Test-only bootstrap hook. Uses real Zotero items/export, SQLite, file APIs and LyXServer.
var lyzProductionStartup = startup;
var lyzProductionEnsure = LyZBootstrap.ensureLyzInitialized;
var lyzSmokeAlerts = [];
var lyzSmokeRejectRewrite = false;
LyZBootstrap.ensureLyzInitialized = async function() {
    var lyz = Zotero.Lyz;
    if (lyz) {
        var directory = Services.prefs.getStringPref("lyz.smoke.directory");
        lyz.confirm = (message, title) => (message.includes(directory)
            || title === LyZLocale.getString("lyz-msg-record-changed-title"))
            && !(lyzSmokeRejectRewrite && title === LyZLocale.getString("lyz-msg-confirm-update-lyx-docs-title"));
        lyz.alert = (message, title) => lyzSmokeAlerts.push({ title, message });
        LyZServer.alert = (message, title) => lyzSmokeAlerts.push({ title, message });
    }
    return lyzProductionEnsure.call(this);
};
startup = async function(data, reason) {
    await lyzProductionStartup(data, reason);
    setTimeout(() => lyzInstalledLifecycle(), 0);
};

async function lyzInstalledLifecycle() {
    var directory = Services.prefs.getStringPref("lyz.smoke.directory");
    var report = { zotero: Zotero.version, platform: Services.appinfo.platformVersion,
        passed: false, checks: [], alerts: lyzSmokeAlerts };
    var assert = (condition, message) => {
        if (!condition) throw new Error(message);
        report.checks.push(message);
    };
    var path = name => PathUtils.join(directory, name);
    var master = path("Mester árvíztűrő.lyx").replace(/\\/g, "/");
    var child = path("Gyermek tükörfúrógép.lyx").replace(/\\/g, "/");
    var other = path("Másik dokumentum.lyx").replace(/\\/g, "/");
    var bib = path("közös könyvtár.bib");
    var otherBib = path("másik könyvtár.bib");
    var read = async file => new TextDecoder().decode(await LyZFiles.read(file));
    var fingerprint = async file => LyZKeyUpdate.fingerprint(await LyZFiles.read(file));
    var snapshot = async lyz => ({
        files: await Promise.all([bib, master, child, other, otherBib].map(fingerprint)),
        keys: JSON.stringify((await LyZDatabase.getKeysForBib(lyz, bib)).map(row => ({ key: row.key, zid: row.zid })))
    });
    try {
        await LyZBootstrap.ensureLyzInitialized();
        var lyz = Zotero.Lyz;
        assert(lyz.initialized && !lyz.databaseBlocked, "isolated Zotero database initializes");
        var command = value => LyZServer.requireCommand(lyz, value);
        if (Services.prefs.getStringPref("lyz.smoke.phase") === "lifecycle") {
            var originalPipe = Services.prefs.getStringPref("extensions.lyz.lyxserver");
            var originalTimeout = LyZServer.responseTimeoutMS;
            var silentPipe = Services.prefs.getStringPref("lyz.smoke.silentPipe");
            try {
                LyZServer.responseTimeoutMS = 500;
                Services.prefs.setStringPref("extensions.lyz.lyxserver", silentPipe + "-missing");
                var failure;
                try { await command("server-get-filename"); } catch (error) { failure = error; }
                assert(failure?.code === "missing-pipe", "native missing pipe fails with a structured category");
                Services.prefs.setStringPref("extensions.lyz.lyxserver", silentPipe);
                var ticked = false;
                setTimeout(() => { ticked = true; }, 50);
                var started = Date.now();
                failure = null;
                try { await command("server-get-filename"); } catch (error) { failure = error; }
                assert(failure?.code === "timeout" && Date.now() - started < 1500,
                    "a real connected silent pipe times out within the request bound");
                assert(ticked, "Zotero UI event loop remains responsive during native pipe waiting");
            } finally {
                Services.prefs.setStringPref("extensions.lyz.lyxserver", originalPipe);
                LyZServer.responseTimeoutMS = originalTimeout;
            }
        }
        var active = await command("server-get-filename");
        if (Services.prefs.getStringPref("lyz.smoke.phase") === "recover") {
            var interrupted = await IOUtils.readJSON(path("crash-ready.json"));
            report.checks = interrupted.checks;
            assert(![master, child].some(file => LyZKeyUpdate.normalizePath(file, lyz.os)
                === LyZKeyUpdate.normalizePath(active, lyz.os)), "affected LyX buffers were closed before startup recovery");
            assert(JSON.stringify(await snapshot(lyz)) === JSON.stringify(interrupted.before),
                "actual Zotero process termination and restart restore original file hashes and mappings");
            assert(!lyz.recoveryRequired && !(await LyZDatabase.listKeyUpdates(lyz)).length,
                "native restart recovery retires the prepared journal and unblocks changes");
            await command("file-open:" + master);
            assert(await LyZBootstrap.runCommand("updateBibtexAll"), "a recovered native transaction can be retried successfully");
            var retried = await LyZDatabase.getKeysForBib(lyz, bib);
            assert([await read(master), await read(child)].every(text => text.includes('key "' + retried[0].key + '"')),
                "retry commits consistent citations in both documents");
            var restoredItem = lyz.getZoteroItem(retried[0].zid);
            restoredItem.setCreators([{ firstName: "Test", lastName: "Recreated", creatorType: "author" }]);
            await restoredItem.saveTx();
            var pane = Zotero.getMainWindow().ZoteroPane;
            await pane.selectItem(restoredItem.id);
            var preservedKey = retried[0].key;
            await LyZFiles.remove(bib);
            await LyZBootstrap.runCommand("checkAndCite");
            await command("buffer-write:force");
            assert((await read(bib)).includes("@article{" + preservedKey + ","),
                "native missing bibliography recreation preserves the document's existing key");
            assert((await LyZDatabase.getKeysForBib(lyz, bib))[0].key === preservedKey,
                "native recreation leaves existing key mappings unchanged despite changed metadata");

            var addedItem = new Zotero.Item("journalArticle");
            addedItem.setField("title", "New item during mapped bibliography replacement");
            addedItem.setField("date", "2026");
            addedItem.setCreators([{ firstName: "Test", lastName: "Additional", creatorType: "author" }]);
            await addedItem.saveTx();
            await pane.selectItems([restoredItem.id, addedItem.id]);
            await LyZDatabase.deleteDocument(lyz, master);
            var nativeSelect = lyz.selectBibForDocument;
            lyz.selectBibForDocument = async () => ({ path: bib, replace: true });
            try { await LyZBootstrap.runCommand("checkAndCite"); }
            finally { lyz.selectBibForDocument = nativeSelect; }
            await command("buffer-write:force");
            var replacementKeys = await LyZDatabase.getKeysForBib(lyz, bib);
            var replacementText = await read(bib);
            assert(replacementKeys.length === 2 && replacementKeys.every(row => replacementText.includes("@article{" + row.key + ",")),
                "native mapped-file replacement retains existing entries and adds the new selection");
            var insertedText = await read(master);
            assert(replacementKeys.every(row => insertedText.includes(row.key))
                && (await LyZDatabase.getDocumentRecord(lyz, master))[0].bib === bib,
                "native replacement inserts valid keys and restores the document association");
            var beforeSwitch = await snapshot(lyz);
            await pane.selectItem(addedItem.id);
            var exportItems = lyz.exportToBibtex;
            lyz.exportToBibtex = async function(...args) {
                var entries = await exportItems.apply(this, args);
                await command("file-open:" + other);
                return entries;
            };
            var stopped = false;
            try { await lyz.checkAndCite(); }
            catch (error) {
                stopped = error.message === LyZLocale.getString("lyz-msg-document-changed", { doc: master });
            } finally { lyz.exportToBibtex = exportItems; }
            assert(stopped && await command("server-get-filename") === other,
                "switching to an unrelated document during export stops citation insertion");
            await command("buffer-write:force");
            assert(!(await read(other)).includes("CommandInset citation")
                && await fingerprint(bib) === beforeSwitch.files[0],
                "the unrelated document receives no citation and the original bibliography is unchanged");

            var picker = lyz.getFilePicker;
            var confirm = lyz.confirm;
            var overwritePrompt;
            lyz.getFilePicker = async () => [false, {
                init() {}, appendFilter() {}, returnOK: 0, async show() { return 0; }, file: bib.slice(0, -4)
            }];
            lyz.confirm = message => { overwritePrompt = message; return false; };
            try {
                assert(!await lyz.dialog_FilePickerSave(null, "test", "BibTeX", "*.bib")
                    && overwritePrompt.includes(bib) && await fingerprint(bib) === beforeSwitch.files[0],
                    "declining replacement after adding the extension preserves the existing file");
            } finally { lyz.getFilePicker = picker; lyz.confirm = confirm; }
            report.passed = true;
            report.restartedAfterTermination = true;
            return;
        }
        assert(LyZKeyUpdate.normalizePath(active, lyz.os) === LyZKeyUpdate.normalizePath(master, lyz.os),
            "native LyXServer reaches only the isolated Unicode fixture");
        await LyZDatabase.addDocument(lyz, master, bib);
        await LyZDatabase.addDocument(lyz, child, bib);
        await LyZDatabase.addDocument(lyz, other, otherBib);
        var untouched = [await fingerprint(other), await fingerprint(otherBib)];
        var item = new Zotero.Item("journalArticle");
        item.setField("title", "Isolated citation original title");
        item.setField("date", "2026");
        item.setCreators([{ firstName: "Test", lastName: "Original", creatorType: "author" }]);
        await item.saveTx();
        var zid = Zotero.Items.getLibraryKeyHash(item);
        var pane = Zotero.getMainWindow().ZoteroPane;
        await pane.selectItem(item.id);
        assert(pane.getSelectedItems().some(selected => selected.id === item.id), "real Zotero item is selected in the isolated library");
        await LyZBootstrap.runCommand("checkAndCite");
        await command("buffer-write:force");
        var initial = await LyZDatabase.getKeysForBib(lyz, bib);
        assert(initial.length === 1 && initial[0].zid === zid && (await read(bib)).includes("@article"),
            "production citation workflow exports a real BibTeX entry and commits its mapping");
        var oldKey = initial[0].key;
        assert((await read(master)).includes('key "' + oldKey + '"'), "native LyX citation insertion uses the exported key");
        await command("file-open:" + child);
        await LyZBootstrap.runCommand("checkAndCite");
        await command("buffer-write:force");
        assert((await read(child)).includes('key "' + oldKey + '"'), "both documents cite the shared bibliography");
        await command("self-insert:UNSAVED CHILD EDIT");
        await command("file-open:" + master);
        await command("self-insert:UNSAVED MASTER EDIT");
        item.setField("title", "Changed citation replacement title");
        item.setCreators([{ firstName: "Test", lastName: "Replacement", creatorType: "author" }]);
        await item.saveTx();
        var xy = await lyz.lyxGetPos();
        assert(typeof xy === "string" && xy.length > 0, "native cursor position query works through the bounded transport");
        await LyZBootstrap.runCommand("checkAndCite");
        await command("buffer-write:force");
        assert((await LyZDatabase.getKeysForBib(lyz, bib))[0].key !== oldKey,
            "changed-key citation performs the production multi-document update and cursor restoration");
        var updated = await LyZDatabase.getKeysForBib(lyz, bib);
        var newKey = updated[0].key;
        report.keys = { oldKey, newKey };
        assert(newKey !== oldKey && (await read(bib)).includes("@article{" + newKey + ","),
            "changed item metadata produces a new exported key and committed mapping");
        for (var [file, marker] of [[master, "UNSAVED MASTER EDIT"], [child, "UNSAVED CHILD EDIT"]]) {
            var text = await read(file);
            // The inserted citation may split the saved text marker at the
            // restored cursor. Compare its text after removing citation insets.
            var plainText = text.replace(/\\begin_inset CommandInset citation[\s\S]*?\\end_inset/g, "").replace(/\r?\n/g, "");
            assert(text.includes('key "' + newKey + '"') && !text.includes('key "' + oldKey + '"') && plainText.includes(marker),
                "key rewrite and unsaved edit are preserved: " + LyZFiles.filename(file));
        }
        assert((await fingerprint(other)) === untouched[0] && (await fingerprint(otherBib)) === untouched[1], "unrelated document and bibliography remain byte-identical");
        assert(LyZKeyUpdate.normalizePath(await command("server-get-filename"), lyz.os) === LyZKeyUpdate.normalizePath(master, lyz.os),
            "original active document is reopened last");
        var backups = (await IOUtils.getChildren(directory)).filter(file => file.endsWith(".lyz~"));
        assert(backups.length === 3, "unique native backups exist for bibliography and both documents");
        for (var file of [master, child]) {
            var backup = backups.find(candidate => LyZKeyUpdate.normalizePath(candidate, lyz.os).startsWith(LyZKeyUpdate.normalizePath(file + ".", lyz.os)));
            var text = await read(backup);
            assert(text.includes('key "' + oldKey + '"') && text.includes(file === master ? "UNSAVED MASTER EDIT" : "UNSAVED CHILD EDIT"),
                "backup preserves pre-rewrite citations and saved edits: " + LyZFiles.filename(file));
        }
        assert(!(await LyZDatabase.listKeyUpdates(lyz)).length, "successful update retires its native SQLite recovery journal");
        item.setCreators([{ firstName: "Test", lastName: "Canceled", creatorType: "author" }]);
        await item.saveTx();
        var before = await snapshot(lyz);
        lyzSmokeRejectRewrite = true;
        assert(!await LyZBootstrap.runCommand("updateBibtexAll"), "canceling rewrite aborts the production update");
        lyzSmokeRejectRewrite = false;
        assert(JSON.stringify(await snapshot(lyz)) === JSON.stringify(before), "cancel leaves files and mappings unchanged");
        assert(!lyzSmokeAlerts.length, "native workflow emits no failure alerts");
        await command("buffer-switch:" + child);
        await command("buffer-close");
        // On macOS closing the child can leave LyX without an active buffer.
        if (Zotero.isMac) await command("file-open:" + master);
        assert(await LyZBootstrap.runCommand("updateBibtexAll"), "an associated closed document is opened, rewritten and reopened");
        var closedKey = (await LyZDatabase.getKeysForBib(lyz, bib))[0].key;
        assert((await read(child)).includes('key "' + closedKey + '"'), "the initially closed child receives the committed key");
        item.setCreators([{ firstName: "Test", lastName: "CaughtFailure", creatorType: "author" }]);
        await item.saveTx();
        before = await snapshot(lyz);
        var nativeWrite = LyZFiles.write;
        var failed = false;
        LyZFiles.write = async function(file, bytes, options) {
            if (!failed && LyZKeyUpdate.normalizePath(file, lyz.os) === LyZKeyUpdate.normalizePath(master, lyz.os)) {
                failed = true;
                throw new Error("Injected fixture document write failure");
            }
            return nativeWrite.call(this, file, bytes, options);
        };
        try {
            assert(!await LyZBootstrap.runCommand("updateBibtexAll"), "a caught write failure aborts the installed update");
        } finally { LyZFiles.write = nativeWrite; }
        assert(failed && JSON.stringify(await snapshot(lyz)) === JSON.stringify(before),
            "native rollback restores already replaced files and retains original mappings");
        assert(!(await LyZDatabase.listKeyUpdates(lyz)).length, "verified native rollback retires its journal");
        assert(lyzSmokeAlerts.length === 1, "caught failure is reported once");
        lyzSmokeAlerts.length = 0;
        item.setCreators([{ firstName: "Test", lastName: "Interrupted", creatorType: "author" }]);
        await item.saveTx();
        before = await snapshot(lyz);
        LyZFiles.write = async function(file, bytes, options) {
            var written = await nativeWrite.call(this, file, bytes, options);
            if (LyZKeyUpdate.normalizePath(file, lyz.os) === LyZKeyUpdate.normalizePath(bib, lyz.os)) {
                var journal = await LyZDatabase.listKeyUpdates(lyz);
                assert(journal.length === 1 && journal[0].state === "prepared", "native crash checkpoint follows durable journal preparation and first file replacement");
                await IOUtils.writeUTF8(path("crash-ready.json"), JSON.stringify({ before, checks: report.checks }),
                    { tmpPath: path("crash-ready.tmp"), flush: true });
                // Runner terminates this exact Zotero process. No rollback/finally executes.
                return new Promise(() => {});
            }
            return written;
        };
        await LyZBootstrap.runCommand("updateBibtexAll");
        throw new Error("Runner did not terminate the isolated crash checkpoint");
    } catch (error) {
        report.error = String(error);
        report.stack = error.stack;
    } finally {
        try {
            await IOUtils.writeUTF8(path("result.json"), JSON.stringify(report, null, 2));
        } finally {
            Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
        }
    }
}
