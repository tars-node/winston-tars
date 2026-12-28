const fs = require('fs');
const path = require('path');
const assert = require('assert');
const rotate = require('util').promisify(require('../transport/tars-rotate/core').rotate);

describe('log retention', function () {
    it('keeps only the two latest archives and preserves unrelated files', async function () {
        const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'retention-'));
        const file = name => path.join(dir, name);
        try {
            fs.writeFileSync(file('other.log'), 'untouched');
            for (let i = 0; i < 5; i++) {
                fs.writeFileSync(file('app.log'), 'entry ' + i);
                assert.strictEqual(await rotate(dir, 'app', '.log', file('app.log'), 3, 1, '.'), true);
            }
            assert.strictEqual(fs.readFileSync(file('app.1.log'), 'utf8'), 'entry 4');
            assert.strictEqual(fs.readFileSync(file('app.2.log'), 'utf8'), 'entry 3');
            assert.strictEqual(fs.existsSync(file('app.3.log')), false);
            assert.strictEqual(fs.readFileSync(file('other.log'), 'utf8'), 'untouched');
        } finally {
            fs.rmSync(dir, {recursive: true, force: true});
        }
    });
});
