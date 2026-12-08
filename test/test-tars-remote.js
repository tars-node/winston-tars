var assert = require('assert');
var EventEmitter = require('events').EventEmitter;
var Formatter = require('../lib/formatter');
var TarsRemote = require('../transport/tars-remote');

function createRemote(client, options) {
	var remote = Object.create(TarsRemote.prototype);
	EventEmitter.call(remote);
	remote._client = client;
	remote._logInfo = {};
	remote.options = Object.assign({
		interval: 0,
		bufferSize: 10,
		maxRetries: 0,
		retryInterval: 1,
		prefix: undefined,
		formatter: Formatter.Detail()
	}, options || {});
	remote._buffer = [];
	remote._timerid = undefined;
	remote._retryTimer = undefined;
	remote._flushing = false;
	remote._flushAgain = false;
	remote._closeRequested = false;
	remote._closed = false;
	return remote;
}

function wait(ms) {
	return new Promise(function(resolve) { setTimeout(resolve, ms); });
}

describe('TarsRemote', function() {
	it('waits for RPC success before acknowledging log callbacks', function() {
		var resolveRequest;
		var client = {
			loggerbyInfo: function() {
				return new Promise(function(resolve) { resolveRequest = resolve; });
			},
			disconnect: function() {}
		};
		var remote = createRemote(client);
		var callbackResult;

		remote.log('info', 'hello', {}, function(err) { callbackResult = err || true; });
		remote._flush();
		assert.strictEqual(callbackResult, undefined);
		resolveRequest();

		return wait(0).then(function() {
			assert.strictEqual(callbackResult, true);
		});
	});

	it('retries failed batches and reports the final error', function() {
		var attempts = 0;
		var failure = new Error('remote unavailable');
		var client = {
			loggerbyInfo: function() {
				attempts += 1;
				return Promise.reject(failure);
			},
			disconnect: function() {}
		};
		var remote = createRemote(client, {maxRetries: 1, retryInterval: 1});
		var callbackError;
		var emittedError;
		remote.on('error', function(err) { emittedError = err; });

		remote.log('info', 'hello', {}, function(err) { callbackError = err; });
		remote._flush();

		return wait(20).then(function() {
			assert.strictEqual(attempts, 2);
			assert.strictEqual(callbackError, failure);
			assert.strictEqual(emittedError, failure);
		});
	});

	it('retries when the RPC client throws synchronously', function() {
		var attempts = 0;
		var failure = new Error('synchronous failure');
		var client = {
			loggerbyInfo: function() {
				attempts += 1;
				if (attempts === 1) {
					throw failure;
				}
				return Promise.resolve();
			},
			disconnect: function() {}
		};
		var remote = createRemote(client, {maxRetries: 1, retryInterval: 1});
		var callbackError;

		remote.log('info', 'hello', {}, function(err) { callbackError = err; });
		remote._flush();

		return wait(20).then(function() {
			assert.strictEqual(attempts, 2);
			assert.strictEqual(callbackError, null);
		});
	});

	it('rejects the oldest entry when the remote buffer is full', function() {
		var remote = createRemote({loggerbyInfo: function() { return Promise.resolve(); }}, {
			bufferSize: 1
		});
		var firstError;
		var secondError;
		remote._flushing = true;

		remote.log('info', 'first', {}, function(err) { firstError = err; });
		remote.log('info', 'second', {}, function(err) { secondError = err; });

		assert.strictEqual(firstError.message, 'remote log buffer is full');
		assert.strictEqual(secondError, undefined);
		remote._closed = true;
		if (remote._timerid) {
			clearTimeout(remote._timerid);
		}
	});

	it('disconnects immediately when closed without pending logs', function() {
		var disconnected = false;
		var remote = createRemote({
			loggerbyInfo: function() { return Promise.resolve(); },
			disconnect: function() { disconnected = true; }
		});

		remote.close();

		assert.strictEqual(disconnected, true);
		assert.strictEqual(remote._closed, true);
	});

	it('flushes pending logs before disconnecting', function() {
		var calls = 0;
		var client = {
			loggerbyInfo: function() {
				calls += 1;
				return Promise.resolve();
			},
			disconnect: function() { calls += 1; }
		};
		var remote = createRemote(client);
		var callbackCalled = false;
		remote.log('info', 'hello', {}, function(err) {
			assert.ifError(err);
			callbackCalled = true;
		});

		remote.close();
		return wait(0).then(function() {
			assert.strictEqual(callbackCalled, true);
			assert.strictEqual(calls, 2);
			assert.strictEqual(remote._closed, true);
		});
	});

	it('does not hang when closing during a retry', function() {
		var attempts = 0;
		var disconnected = false;
		var client = {
			loggerbyInfo: function() {
				attempts += 1;
				return attempts === 1 ? Promise.reject(new Error('temporary failure')) : Promise.resolve();
			},
			disconnect: function() { disconnected = true; }
		};
		var remote = createRemote(client, {maxRetries: 1, retryInterval: 2});
		var callbackCalled = false;
		remote.log('info', 'hello', {}, function(err) {
			assert.ifError(err);
			callbackCalled = true;
		});

		remote._flush();
		remote.close();
		return wait(20).then(function() {
			assert.strictEqual(attempts, 2);
			assert.strictEqual(callbackCalled, true);
			assert.strictEqual(disconnected, true);
			assert.strictEqual(remote._closed, true);
		});
	});
});
