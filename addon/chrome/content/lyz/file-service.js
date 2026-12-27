// Keep LyX/database paths intact; convert separators only at native filesystem boundaries.
var LyZFiles = {
    nativePath(path) {
        return Zotero.isWin && typeof path === "string" ? path.replace(/\//g, "\\") : path;
    },
    read(path, options) { return IOUtils.read(this.nativePath(path), options); },
    async readOptional(path) {
        try { return await this.read(path); }
        catch (error) {
            if (error.name === "NotFoundError") return null;
            throw error;
        }
    },
    stat(path) { return IOUtils.stat(this.nativePath(path)); },
    remove(path, options) { return IOUtils.remove(this.nativePath(path), options); },
    moveNew(source, target) {
        return IOUtils.move(this.nativePath(source), this.nativePath(target), { noOverwrite: true });
    },
    copy(source, target, options) { return IOUtils.copy(this.nativePath(source), this.nativePath(target), options); },
    write(path, bytes, options) {
        if (options?.tmpPath) options = { ...options, tmpPath: this.nativePath(options.tmpPath) };
        return IOUtils.write(this.nativePath(path), bytes, options);
    },
    normalize(path) { return PathUtils.normalize(this.nativePath(path)); },
    isAbsolute(path) { return PathUtils.isAbsolute(this.nativePath(path)); },
    parent(path) { return PathUtils.parent(this.nativePath(path)); },
    filename(path) { return PathUtils.filename(this.nativePath(path)); }
};
