var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var EventEmitter = require('events').EventEmitter;
var TarsBase = require('../transport/tars-base');

function wait(ms) {
	return new Promise(function(resolve) { setTimeout(resolve, ms); });
}

function tempDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'winston-tars-'));
}

function removeDir(dir) {
	fs.readdirSync(dir).forEach(function(name) {
		fs.unlinkSync(path.join(dir, name));
	});
	fs.rmdirSync(dir);
}

describe('TarsBase', function() {
	it('retries after a file check failure', function(done) {
		var dir = tempDir();
		var filename = path.join(dir, 'app.log');
		var transport = new TarsBase({filename: filename, interval: 5});
		var checks = 0;
		var callbackCount = 0;
		var originalCheckfile = transport._checkfile;
		transport._checkfile = function(cb) {
			checks += 1;
			if (checks === 1) {
				cb(new Error('temporary check failure'));
				return;
			}
			originalCheckfile.call(transport, cb);
		};
		transport.on('error', function() {});

		transport.log('info', 'hello', {}, function(err) {
			callbackCount += 1;
			assert.ifError(err);
		});

		wait(50).then(function() {
			assert.ok(checks >= 2);
			assert.strictEqual(callbackCount, 1);
			assert.ok(fs.readFileSync(filename, 'utf8').indexOf('hello') !== -1);
			transport.close();
			removeDir(dir);
			done();
		}).catch(function(err) {
			transport.close();
			removeDir(dir);
			done(err);
		});
	});

	it('reports overflow and close errors instead of leaving callbacks pending', function() {
		var dir = tempDir();
		var transport = new TarsBase({filename: path.join(dir, 'app.log'), bufferSize: 1});
		transport._opening = true;
		var firstError;
		var secondError;

		transport.log('info', 'first', {}, function(err) { firstError = err; });
		transport.log('info', 'second', {}, function(err) { secondError = err; });
		transport.close();

		assert.strictEqual(firstError.message, 'log buffer is full');
		assert.strictEqual(secondError.message, 'transport is closed');
		removeDir(dir);
	});

	it('reports formatter errors through the log callback', function() {
		var dir = tempDir();
		var transport = new TarsBase({
			filename: path.join(dir, 'app.log'),
			formatter: function() { throw new Error('format failed'); }
		});
		var callbackError;

		transport.log('info', 'hello', {}, function(err) { callbackError = err; });

		assert.strictEqual(callbackError.message, 'format failed');
		assert.strictEqual(transport._lastError, callbackError);
		transport.close();
		removeDir(dir);
	});

	it('clears a failed stream and preserves the error for recovery', function() {
		var dir = tempDir();
		var transport = new TarsBase({filename: path.join(dir, 'app.log'), interval: 0});
		var stream = new EventEmitter();
		var failure = new Error('stream failed');
		transport._stream = stream;

		transport._handleStreamError(stream, failure);

		assert.strictEqual(transport._stream, undefined);
		assert.strictEqual(transport._lastError, failure);
		transport.close();
		removeDir(dir);
	});

	it('keeps a shared file transport alive until the last close', function() {
		var dir = tempDir();
		var filename = path.join(dir, 'shared.log');
		var first = new TarsBase({filename: filename});
		var second = new TarsBase({filename: filename});

		assert.strictEqual(first, second);
		first.close();
		assert.strictEqual(second._closed, false);
		second.close();
		assert.strictEqual(second._closed, true);
		removeDir(dir);
	});
});
