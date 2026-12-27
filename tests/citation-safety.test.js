"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { join } = require("node:path");
const test = require("node:test");
const { fixture } = require("./helpers/key-update-fixture");

const commands = f => f.events.filter(([type]) => type === "lyx").map(([, cmd]) => cmd);
const read = f => fs.readFile(f.bib, "utf8");

test("save checks the final .bib path without pre-creating it", async t => {
    const f = await fixture(t, { citation: ["C"] });
    const picker = { file: f.bib.slice(0, -4), returnOK: 0, returnReplace: 1,
        init() {}, appendFilter() {}, async show() { return 0; } };
    f.lyz.getFilePicker = async () => [false, picker];
    const choose = () => f.lyz.dialog_FilePickerSave(null, "", "", "*.bib");
    let prompt;
    f.lyz.confirm = message => { prompt = message; return false; };
    assert.equal(await choose(), false);
    assert.equal(prompt.bib, f.bib);
    await f.unchangedFiles();
    picker.file = join(f.directory, "new");
    assert.equal((await choose()).path, picker.file + ".bib");
    await assert.rejects(fs.stat(picker.file + ".bib"), { code: "ENOENT" });
});

test("append retains the old backup directory and verifies a fresh backup", async t => {
    const f = await fixture(t, { citation: ["C"] });
    await fs.mkdir(f.bib + ".lyz~");
    const note = join(f.bib + ".lyz~", "note");
    await fs.writeFile(note, "keep");
    await f.lyz.checkAndCite();
    assert.equal(await fs.readFile(note, "utf8"), "keep");
    const backup = f.events.find(([type]) => type === "backup")[2];
    assert.deepEqual(await fs.readFile(backup), Buffer.from(f.originals.get(f.bib)));
    assert.match(await read(f), /1_A 1_B 1_C\n/);
    assert.equal(commands(f).at(-1), "citation-insert:c");
});

test("a shared file supplies its own key even when missing from local SQLite", async t => {
    const f = await fixture(t, { citation: ["B"], key: "different" });
    await f.mappings.deleteKeyForZidAndBib(f.lyz, "1_B", f.bib);
    await f.lyz.checkAndCite();
    await f.unchangedFiles();
    assert.equal(commands(f).at(-1), "citation-insert:b");
    assert.ok(!f.events.some(([type]) => type === "write"));
});

test("a mixed selection allocates the new key after the coordinated update", async t => {
    const f = await fixture(t, { citation: ["C", "A"] });
    f.lyz.prefs.getCharPref = name => name === "citekey" ? "title" : "test";
    f.lyz.prefs.getBoolPref = name => name === "createCiteKey";
    f.lyz.getZoteroItem = zid => ({ key: zid.slice(2), title: zid === "1_B" ? "Other" : "Papers" });
    let token = 0;
    f.context.Services.uuid.generateUUID = () => "{test-" + ++token + "}";
    await f.lyz.checkAndCite();
    assert.equal(commands(f).at(-1), "citation-insert:papers2,papers");
    assert.deepEqual(f.keys().map(row => row.key), ["papers", "other", "papers2"]);
    f.service.parseBibliography(await fs.readFile(f.bib), f.keys());
});

for (const [selection, key] of [[["C"], "a"], [["C","D"], "same"]]) {
    test("translator collision is rejected before append: " + key, async t => {
        const f = await fixture(t, { citation: selection, key });
        await assert.rejects(f.lyz.checkAndCite(), /duplicate|collision/i);
        await f.unchangedFiles();
        assert.deepEqual(f.events, []);
    });
}

test("a switch during export stops before writes or insertion", async t => {
    const f = await fixture(t, { citation: ["C"] });
    const original = f.lyz.exportToBibtex;
    f.lyz.exportToBibtex = async (...args) => {
        f.lyz.lyxGetDoc = async () => f.unrelated;
        return original(...args);
    };
    await assert.rejects(f.lyz.checkAndCite(), /document/i);
    await f.unchangedFiles();
    assert.deepEqual(f.events, []);
});

test("failed second key rolls back the file and all SQLite rows, retry is unique", async t => {
    const f = await fixture(t, { citation: ["C", "D"] });
    const insert = f.mappings.insertKey;
    f.mappings.insertKey = async function(...args) {
        if (args[3] === "1_D") throw new Error("failed second insert");
        return insert.apply(this, args);
    };
    await assert.rejects(f.lyz.checkAndCite(), /failed second insert/);
    await f.unchangedFiles();
    assert.deepEqual(commands(f), []);
    f.mappings.insertKey = insert;
    f.context.Services.uuid.generateUUID = () => "{retry}";
    await f.lyz.checkAndCite();
    assert.equal(f.service.parseBibliography(await fs.readFile(f.bib)).zids.length, 4);
    assert.equal(f.keys().length, 4);
});

test("association failure rolls back the verified bibliography and keys", async t => {
    const f = await fixture(t, { citation: ["C"] });
    await f.mappings.deleteDocument(f.lyz, f.docs[0]);
    f.mappings.setDocumentBib = async () => { throw new Error("association failed"); };
    await assert.rejects(f.lyz.checkAndCite(), /association failed/);
    await f.unchangedFiles();
    assert.equal((await f.mappings.getDocumentRecord(f.lyz, f.docs[0])).length, 0);
    assert.deepEqual(commands(f), []);
});

test("missing bibliography stays absent after a rejected commit", async t => {
    const f = await fixture(t, { citation: ["C"], databaseFailure: true });
    await fs.rm(f.bib);
    await assert.rejects(f.lyz.checkAndCite(), /database commit failed/);
    await assert.rejects(read(f), { code: "ENOENT" });
    assert.equal(f.keys().length, 2);
    assert.equal((await f.mappings.listKeyUpdates(f.lyz)).length, 0);
});

test("a newly appearing destination survives the first save", async t => {
    const f = await fixture(t, { citation: ["C"] });
    await fs.rm(f.bib);
    const original = f.lyz.exportToBibtex;
    f.lyz.exportToBibtex = async (...args) => {
        await fs.writeFile(f.bib, "external");
        return original(...args);
    };
    await assert.rejects(f.lyz.checkAndCite(), /changed/);
    assert.equal(await read(f), "external");
    assert.equal(f.keys().length, 2);
});

for (const command of ["citation-insert:c", "server-set-xy:12 34"]) {
    test("LyX rejection stops the operation without retry: " + command, async t => {
        const cursor = command.startsWith("server-set");
        const f = await fixture(t, { citation: [cursor ? "A" : "C"], commandFailure: command });
        if (cursor) {
            f.options.key = "updated";
            f.lyz.updateBibtexAll = async () => true;
        }
        f.context.LyZServer.askServer = async () => true;
        await assert.rejects(f.lyz.checkAndCite(), /LyX rejected/);
        assert.equal(commands(f).at(-1), command);
        assert.equal(commands(f).filter(c => c === command).length, 1);
    });
}

test("many colliding keys use one lookup and allow owners to reuse earlier suffixes", async t => {
    const f = await fixture(t, { citation: ["C"] });
    f.lyz.prefs.getCharPref = name => name === "citekey" ? "title" : "test";
    f.lyz.prefs.getBoolPref = name => name === "createCiteKey";
    await f.mappings.updateKey(f.lyz, "papers2", "1_A", f.bib);
    await f.mappings.updateKey(f.lyz, "papers", "1_B", f.bib);
    let lookups = 0;
    const query = f.lyz.DB.queryAsync;
    f.lyz.DB.queryAsync = async (...args) => { lookups++; return query(...args); };
    const batch = Array.from({ length: 250 }, (_, i) => ({ key: "C" + i }));
    const result = await f.lyz.exportToBibtex([...batch, { key: "A" }, { key: "B" }], f.bib, null, ["papers4"]);
    assert.equal(result["1_C0"][0], "papers3");
    assert.equal(result["1_C1"][0], "papers5");
    assert.equal(result["1_C249"][0], "papers253");
    assert.equal(result["1_A"][0], "papers2");
    assert.equal(result["1_B"][0], "papers");
    assert.equal(lookups, 1);
});

test("a missing mapped entry blocks implicit key changes before document rewriting", async t => {
    const f = await fixture(t, { citation: ["A"], key: "changed" });
    const text = "1_B\n@article{b,}\n";
    await fs.writeFile(f.bib, text);
    await assert.rejects(f.lyz.checkAndCite(), /bib-mismatch/);
    assert.deepEqual(f.events, []);
    assert.equal(await read(f), text);
    assert.equal(f.keys().length, 2);
});

test("do not cite a stale key when a shared file changes during export", async t => {
    const f = await fixture(t, { citation: ["A"] });
    const original = f.lyz.exportToBibtex;
    f.lyz.exportToBibtex = async (...args) => {
        await fs.writeFile(f.bib, "external change");
        return original(...args);
    };
    await assert.rejects(f.lyz.checkAndCite(), /bib-mismatch/);
    assert.deepEqual(f.events, []);
    assert.equal(await read(f), "external change");
});

test("exclusive create never moves a competing identical file into a backup", async t => {
    const f = await fixture(t, { citation: ["C"] });
    await fs.rm(f.bib);
    const move = f.context.IOUtils.move;
    f.context.IOUtils.move = async (source, target, options) => {
        if (target === f.bib) await fs.copyFile(source, target);
        return move(source, target, options);
    };
    await assert.rejects(f.lyz.checkAndCite(), /EEXIST/);
    assert.match(await read(f), /1_A 1_B 1_C/);
    assert.equal(f.keys().length, 2);
    assert.equal(f.lyz.recoveryRequired, false);
});

test("switch during full export cannot be masked by reopening the master", async t => {
    const f = await fixture(t, { citation: ["A"] });
    const original = f.lyz.exportToBibtex;
    f.lyz.exportToBibtex = async (items, ...args) => {
        if (items.length > 1) f.lyz.lyxGetDoc = async () => f.unrelated;
        const entries = await original(items, ...args);
        entries["1_A"] = ["changed", "@article{changed,}\n"];
        return entries;
    };
    await f.lyz.checkAndCite();
    await f.unchangedFiles();
    assert.deepEqual(commands(f), ["server-get-xy"]);
    assert.match(String(f.errors.at(-1)), /document-changed/);
});
