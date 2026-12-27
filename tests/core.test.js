"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { DatabaseSync } = require("node:sqlite");

const projectRoot = resolve(__dirname, "..");

function loadScript(relativePath, globals = {}) {
    const context = vm.createContext(globals);
    vm.runInContext(readFileSync(resolve(projectRoot, relativePath), "utf8"), context);
    return context;
}

test("BibTeX helpers replace only the entry key and preserve field values", () => {
    const { LyZBibTeX } = loadScript("addon/chrome/content/lyz/bibtex-service.js", {
        Zotero: {},
        LyZDatabase: {},
        lyz_charmap: {}
    });
    const source = "@article{old,\n  title={An old result}\n}";

    assert.equal(
        LyZBibTeX.replaceBibTeXKey(source, "old", "new"),
        "@article{new,\n  title={An old result}\n}"
    );
    assert.equal(LyZBibTeX.extractBibTeXKey(source), "old");
    assert.equal(LyZBibTeX.extractBibTeXKey(LyZBibTeX.replaceBibTeXKey(source, "old", "$&")), "$&");
    assert.equal(LyZBibTeX.escapeUnicodeForBibTeX("Árvíztűrő"), "{\\'A}rv{\\'i}zt{\\H{u}}r{\\H{o}}");
});

test("cite key patterns expand every documented keyword and keep other tokens literally", async () => {
    const { LyZBibTeX } = loadScript("addon/chrome/content/lyz/bibtex-service.js", {
        Zotero: {},
        LyZDatabase: { getKeysForBib: async () => [] },
        lyz_charmap: {}
    });
    const values = { author: "einstein", year: "1905", title: "ontheelectrodynamics", zotero: "1_ABCD", zoteroShort: "ABCD" };
    assert.equal(LyZBibTeX.expandCiteKeyPattern("author year title", values), "einstein1905ontheelectrodynamics");
    assert.equal(LyZBibTeX.expandCiteKeyPattern("author _ zoteroShort", values), "einstein_ABCD");
    assert.equal(LyZBibTeX.expandCiteKeyPattern("Author year", values), "Author1905");
    assert.equal(LyZBibTeX.expandCiteKeyPattern("", values), "lyz");

    const lyz = { prefs: { getCharPref: () => "zoteroShort _ year" } };
    const [key, text] = await LyZBibTeX.createCiteKey(lyz, "1_ABCD", "@article{old,\n  year={1905}\n}", "/x.bib", "ABCD", []);
    assert.equal(key, "ABCD_1905");
    assert.equal(text, "@article{ABCD_1905,\n  year={1905}\n}");
});

test("Unix LyX pipe paths expand the home-directory shorthand", () => {
    const { LyZSettings } = loadScript("addon/chrome/content/lyz/settings-service.js", {
        Zotero: { isWin: false },
        Components: { interfaces: { nsIFile: {} } },
        Services: {
            dirsvc: { get: () => ({ path: "/Users/tester" }) },
            prefs: { getBranch: () => ({}) }
        }
    });

    assert.equal(LyZSettings.resolvePath("~/.lyx/lyxpipe"), "/Users/tester/.lyx/lyxpipe");
    assert.equal(LyZSettings.resolvePath("/tmp/lyxpipe"), "/tmp/lyxpipe");
});

test("macOS auto-detection keeps the portable default and selects a live versioned LyX pipe", () => {
    const { LyZSettings } = loadScript("addon/chrome/content/lyz/settings-service.js", {
        Zotero: { isWin: false, isLinux: false },
        Components: { interfaces: { nsIFile: {} } },
        Services: {
            dirsvc: { get: () => ({ path: "/Users/tester" }) },
            prefs: { getBranch: () => ({}) }
        }
    });
    LyZSettings.getMacLyXServerCandidates = () => [
        "/Users/tester/Library/Application Support/LyX-2.5/.lyxpipe",
        "/Users/tester/Library/Application Support/LyX-2.4/.lyxpipe"
    ];
    LyZSettings.getLinuxLyXServerCandidates = () => [];
    LyZSettings.pipeExists = path => path.includes("LyX-2.5");

    assert.equal(LyZSettings.getDefaultLyXServerPath(), "~/.lyx/lyxpipe");
    assert.equal(
        LyZSettings.detectLyXServerPath("~/.lyx/lyxpipe"),
        "/Users/tester/Library/Application Support/LyX-2.5/.lyxpipe"
    );
    assert.equal(LyZSettings.detectLyXServerPath("/custom/lyxpipe"), "/custom/lyxpipe");
});

test("Zotero 10 compatibility is declared in install and update metadata", () => {
    const manifest = JSON.parse(readFileSync(resolve(projectRoot, "addon/manifest.json"), "utf8"));
    const updates = JSON.parse(readFileSync(resolve(projectRoot, "deploy/updates.json"), "utf8"));

    assert.equal(manifest.applications.zotero.strict_max_version, "10.0.*");
    assert.equal(
        updates.addons["lyz@zotero.org"].updates[0].applications.zotero.strict_max_version,
        "10.0.*"
    );
});

test("initialization selects the native Windows, macOS and Linux pipe backend", async () => {
    for (const [os, flags] of [["Win", { isWin: true }], ["Mac", { isMac: true }], ["Linux", { isLinux: true }]]) {
        const { Zotero } = loadScript("addon/chrome/content/lyz/lyz.js", {
            Zotero: { ...flags, Promise: { coroutine: generator => generator }, Schema: { schemaUpdatePromise: Promise.resolve() } },
            Services: { prefs: { getBranch: () => ({}) }, obs: { addObserver() {} } },
            PathUtils: {},
            Components: {
                classes: { "@mozilla.org/appshell/window-mediator;1": { getService: () => ({}) } },
                interfaces: { nsIWindowMediator: {} }
            },
            LyZDatabase: { init: async () => false }
        });
        Zotero.Lyz.setDefaultPrefs = () => {};
        Zotero.Lyz.showDatabaseBlocked = () => {};
        await Zotero.Lyz.initialize();
        assert.equal(Zotero.Lyz.os, os);
    }
});

const { fixture } = require("./helpers/key-update-fixture");

test("a rebuilt bibliography preserves existing citation keys despite changed metadata", async t => {
    const f = await fixture(t, { citation: ["A"], key: "new" });
    assert.equal(await f.lyz.rebuildBibtexFromDatabase(f.bib), true);
    const parsed = f.service.parseBibliography(readFileSync(f.bib), f.keys());
    assert.deepEqual({ ...parsed.oldkeys }, { a: "1_A", b: "1_B" });
});

test("citation mappings are inserted only after the bibliography write succeeds", async t => {
    const f = await fixture(t, { citation: ["C"] });
    const insert = f.mappings.insertKey;
    f.mappings.insertKey = async function(...args) {
        assert.match(readFileSync(f.bib, "utf8"), /@article\{c,/);
        return insert.apply(this, args);
    };
    await f.lyz.checkAndCite();
    assert.equal(f.keys().at(-1).key, "c");
});

test("a failed bibliography write does not create a citation mapping", async t => {
    const f = await fixture(t, { citation: ["C"] });
    f.options.writeFailure = f.bib;
    await assert.rejects(f.lyz.checkAndCite(), /disk full/);
    await f.unchangedFiles();
    assert.ok(!f.events.some(([type]) => type === "lyx"));
});

test("LyX response parser selects the requested client and latest response", () => {
    const { LyZServer } = loadScript("addon/chrome/content/lyz/lyx-server.js");
    const response = [
        "INFO:other:server-get-filename:other.lyx",
        "INFO:lyz2:server-get-filename:first.lyx",
        "INFO:lyz2:server-get-filename:final.lyx"
    ].join("\n");

    assert.equal(
        LyZServer.parseResponseForClient("lyz2", "server-get-filename", response),
        "final.lyx"
    );
    assert.equal(LyZServer.parseResponseForClient("missing", "server-get-filename", response), null);
});

test("LyX request identifiers do not repeat across restarted sessions", () => {
    let serial = 0;
    const globals = { Services: { uuid: { generateUUID: () => "{session" + ++serial + "}" } } };
    const first = loadScript("addon/chrome/content/lyz/lyx-server.js", globals).LyZServer;
    const second = loadScript("addon/chrome/content/lyz/lyx-server.js", globals).LyZServer;
    assert.notEqual(first.createClientID(), second.createClientID());
    assert.equal(first.createClientID(), "lyzsession1_2");
});

class TestDBConnection {
    constructor() {
        this.database = new DatabaseSync(":memory:");
    }

    async queryAsync(sql, params = []) {
        const statement = this.database.prepare(sql);
        if (/^\s*(SELECT|PRAGMA)/i.test(sql)) {
            return statement.all(...params);
        }
        statement.run(...params);
        return [];
    }

    async executeTransaction(callback) {
        this.database.exec("BEGIN");
        try {
            const result = await callback();
            this.database.exec("COMMIT");
            return result;
        } catch (error) {
            this.database.exec("ROLLBACK");
            throw error;
        }
    }

    async closeDatabase() {
        this.database.close();
    }
}

test("database initialization consolidates duplicates and enforces stable mappings", async () => {
    const { LyZDatabase } = loadScript("addon/chrome/content/lyz/database-service.js", {
        Zotero: { DBConnection: TestDBConnection }
    });
    const lyz = {};
    await LyZDatabase.init(lyz);

    await LyZDatabase.addDocument(lyz, "paper.lyx", "old.bib");
    await LyZDatabase.addDocument(lyz, "paper.lyx", "new.bib");
    await LyZDatabase.insertKey(lyz, "first", "new.bib", "1_A");
    await LyZDatabase.insertKey(lyz, "updated", "new.bib", "1_A");

    assert.deepEqual(
        Array.from(await LyZDatabase.getDocumentRecord(lyz, "paper.lyx"), row => ({ ...row })),
        [{ doc: "paper.lyx", bib: "new.bib" }]
    );
    assert.deepEqual(
        Array.from(await LyZDatabase.findKey(lyz, "new.bib", "1_A"), row => ({ ...row })),
        [{ key: "updated" }]
    );

    await LyZDatabase.close(lyz);
});

test("renaming a bibliography merges overlapping key mappings atomically", async () => {
    const { LyZDatabase } = loadScript("addon/chrome/content/lyz/database-service.js", {
        Zotero: { DBConnection: TestDBConnection }
    });
    const lyz = {};
    await LyZDatabase.init(lyz);
    await LyZDatabase.insertKey(lyz, "old-key", "old.bib", "1_A");
    await LyZDatabase.insertKey(lyz, "existing-key", "new.bib", "1_A");
    await LyZDatabase.insertKey(lyz, "second-key", "old.bib", "1_B");

    await LyZDatabase.renameBib(lyz, "new.bib", "old.bib");

    assert.deepEqual(
        Array.from(await LyZDatabase.getKeysForBib(lyz, "new.bib"), row => ({ ...row }))
            .sort((left, right) => left.zid.localeCompare(right.zid)),
        [
            { zid: "1_A", key: "old-key" },
            { zid: "1_B", key: "second-key" }
        ]
    );
    assert.equal((await LyZDatabase.getKeysForBib(lyz, "old.bib")).length, 0);

    await LyZDatabase.close(lyz);
});

test("renaming a document replaces an existing target mapping without duplicates", async () => {
    const { LyZDatabase } = loadScript("addon/chrome/content/lyz/database-service.js", {
        Zotero: { DBConnection: TestDBConnection }
    });
    const lyz = {};
    await LyZDatabase.init(lyz);
    await LyZDatabase.addDocument(lyz, "old.lyx", "source.bib");
    await LyZDatabase.addDocument(lyz, "new.lyx", "previous.bib");

    await LyZDatabase.renameDocument(lyz, "new.lyx", "old.lyx");

    assert.deepEqual(
        Array.from(await LyZDatabase.getDocumentRecord(lyz, "new.lyx"), row => ({ ...row })),
        [{ doc: "new.lyx", bib: "source.bib" }]
    );
    assert.equal((await LyZDatabase.getDocumentRecord(lyz, "old.lyx")).length, 0);

    await LyZDatabase.close(lyz);
});

test("Fluent accepts parameterless messages without throwing or logging", () => {
    const errors = [];
    const { LyZLocale } = loadScript("addon/chrome/content/lyz/locale-service.js", {
        Services: { console: { logStringMessage: value => errors.push(value) } },
        Localization: class {
            formatValueSync(id, args) {
                if (args === null) throw new TypeError("Argument 2 is not an object");
                return "translated";
            }
        }
    });
    assert.equal(LyZLocale.getString("title"), "translated");
    assert.deepEqual(errors, []);
});

test("an alias for a relinked LyX document finds the existing mapping", async t => {
    const f = await fixture(t, { citation: ["A"] });
    const alias = f.docs[0].replace("a-main.lyx", "./a-main.lyx");
    f.lyz.lyxGetDoc = async () => alias;
    assert.deepEqual([...await f.lyz.checkDocInDB()], [f.bib, f.docs[0]]);
    await f.lyz.checkAndCite();
    assert.equal(f.events.at(-1)[1], "citation-insert:a");
});
