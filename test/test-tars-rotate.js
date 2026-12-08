var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var rotate = require('../transport/tars-rotate/core').rotate;

function tempDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'winston-tars-rotate-'));
}

function removeDir(dir) {
	fs.readdirSync(dir).forEach(function(name) {
		fs.unlinkSync(path.join(dir, name));
	});
	fs.rmdirSync(dir);
}

describe('TarsRotate core', function() {
	it('returns false when the current log file does not exist', function(done) {
		var dir = tempDir();
		var filename = path.join(dir, 'missing.log');

		rotate(dir, 'missing', '.log', filename, 3, 1, '.', function(err, rotated) {
			try {
				assert.ifError(err);
				assert.strictEqual(rotated, false);
				removeDir(dir);
				done();
			} catch (error) {
				removeDir(dir);
				done(error);
			}
		});
	});

	it('uses the configured filename separator and keeps rotation errors visible', function(done) {
		var dir = tempDir();
		var filename = path.join(dir, 'app.log');
		fs.writeFileSync(filename, 'current log');
		fs.writeFileSync(path.join(dir, 'app.1.log'), 'old log');

		rotate(dir, 'app', '.log', filename, 3, 1, '.', function(err, rotated) {
			try {
				assert.ifError(err);
				assert.strictEqual(rotated, true);
				assert.strictEqual(fs.readFileSync(path.join(dir, 'app.1.log'), 'utf8'), 'current log');
				assert.strictEqual(fs.readFileSync(path.join(dir, 'app.2.log'), 'utf8'), 'old log');
				removeDir(dir);
				done();
			} catch (error) {
				removeDir(dir);
				done(error);
			}
		});
	});

	it('returns an error when removing the oldest file fails', function(done) {
		var dir = tempDir();
		var filename = path.join(dir, 'app.log');
		fs.writeFileSync(filename, 'current log');
		fs.mkdirSync(path.join(dir, 'app.2.log'));

		rotate(dir, 'app', '.log', filename, 3, 1, '.', function(err, rotated) {
			try {
				assert.ok(err);
				assert.strictEqual(rotated, undefined);
				fs.rmdirSync(path.join(dir, 'app.2.log'));
				removeDir(dir);
				done();
			} catch (error) {
				if (fs.existsSync(path.join(dir, 'app.2.log'))) {
					fs.rmdirSync(path.join(dir, 'app.2.log'));
				}
				removeDir(dir);
				done(error);
			}
		});
	});
});
