"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const fs = require("node:fs/promises");
const test = require("node:test");
const { fixture: createFixture } = require("./helpers/key-update-fixture");

async function fixture(t, options = {}) {
    const selected = options.selected || ["1_A", "1_B"];
    const f = await createFixture(t, { citation: selected.map(id => id.slice(2)) });
    const { lyz, bib, database: db, docs: [doc] } = f;
    db.exec("DELETE FROM keys; DELETE FROM docs");
    for (const [zid, key] of [["1_A", "oldA"], ["1_C", "oldC"]]) {
        await f.mappings.insertKey(lyz, key, bib, zid);
    }
    if (options.associated) await f.mappings.addDocument(lyz, doc, bib);
    const original = "1_A 1_C\n@article{oldA,}\n@book{oldC,}\n";
    if (options.missing) await fs.rm(bib);
    else await fs.writeFile(bib, original);
    const file = () => readFileSync(bib, "utf8");
    const writes = [], commands = [], events = [];
    const requireCommand = f.context.LyZServer.requireCommand;
    f.context.LyZServer.requireCommand = async (...args) => {
        commands.push(args[1]);
        return requireCommand(...args);
    };
    const replace = f.mappings.replaceKeysForBib.bind(f.mappings);
    f.mappings.replaceKeysForBib = async (...args) => {
        const parsed = f.service.parseBibliography(await fs.readFile(bib));
        writes.push({ zids: [...parsed.zids] });
        events.push("file");
        await replace(...args);
        events.push("database");
    };
    if (options.writeFailure) f.context.IOUtils.write = async () => { throw new Error("disk full"); };
    lyz.getZoteroItem = zid => options.unavailable === zid ? null : { key: zid.slice(2) };
    lyz.exportToBibtex = async items => Object.fromEntries(items.map(item => {
        const id = "1_" + item.key;
        const key = options.duplicate ? "oldA" : "generated" + item.key;
        return [id, [key, options.invalid === id ? "not BibTeX" : "@article{" + key + ",\n title={Updated " + item.key + "}\n}\n"]];
    }));
    return { ...f, lyz, db, doc, writes, commands, events, original, file };
}

test("replacement keeps mapped and unselected entries, adds new ones and cites preserved keys", async t => {
    const f = await fixture(t);
    await f.lyz.checkAndCite();
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.writes[0].zids, ["1_A", "1_C", "1_B"]);
    assert.doesNotMatch(f.file(), /@book/);
    for (const key of ["oldA", "oldC", "generatedB"]) assert.ok(f.file().includes("{" + key + ","));
    assert.match(f.file(), /Updated A/);
    assert.deepEqual(f.keys(), [{ zid: "1_A", key: "oldA" }, { zid: "1_B", key: "generatedB" }, { zid: "1_C", key: "oldC" }]);
    assert.equal(f.commands.at(-1), "citation-insert:oldA,generatedB");
    assert.equal(f.events[0], "file");
    assert.equal(f.db.prepare("SELECT bib FROM docs WHERE doc=?").get(f.doc).bib, f.bib);
});

test("replacement writes the complete bibliography even when every selected item is already mapped", async t => {
    const f = await fixture(t, { selected: ["1_A"] });
    await f.lyz.checkAndCite();
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.writes[0].zids, ["1_A", "1_C"]);
    assert.equal(f.commands.at(-1), "citation-insert:oldA");
});

test("missing bibliography recreation preserves old document keys and includes new selections once", async t => {
    const f = await fixture(t, { missing: true, associated: true });
    await f.lyz.checkAndCite();
    assert.deepEqual(f.writes[0].zids, ["1_A", "1_C", "1_B"]);
    assert.ok(f.file().includes("{oldA,") && f.file().includes("{oldC,"));
    assert.equal(f.commands.at(-1), "citation-insert:oldA,generatedB");
});

for (const options of [{ unavailable: "1_C" }, { invalid: "1_C" }, { duplicate: true }, { writeFailure: true }]) {
    test("unsafe replacement preserves file and mappings: " + JSON.stringify(options), async t => {
        const f = await fixture(t, options);
        const before = f.keys();
        await assert.rejects(f.lyz.checkAndCite());
        assert.equal(f.file(), f.original);
        assert.deepEqual(f.keys(), before);
        assert.equal(f.db.prepare("SELECT count(*) AS n FROM docs").get().n, 0);
        assert.deepEqual(f.commands, []);
        assert.deepEqual(f.writes, []);
    });
}

test("changed-key citation gets and restores the cursor, then inserts the committed key", async t => {
    const f = await fixture(t, { associated: true, selected: ["1_A"] });
    f.lyz.updateBibtexAll = async () => {
        f.commands.push("coordinated-update");
        f.db.prepare("UPDATE keys SET key='committedA' WHERE zid='1_A'").run();
        await fs.writeFile(f.bib, f.original.replace("oldA", "committedA"));
        return true;
    };
    await f.lyz.checkAndCite();
    assert.deepEqual(f.commands, ["server-get-xy", "coordinated-update", "server-set-xy:12 34", "citation-insert:committedA"]);
    assert.deepEqual(f.writes, []);
});
